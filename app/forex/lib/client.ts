/**
 * Browser side of the Forex pages: candles through /api/forex (kept in IndexedDB; every request spends a
 * credit of the data key, so the device's copy is used unless a fetch is asked for) and the calls to
 * /api/forex/alerts. The password is the alerts password, remembered
 * by the same key as on /alerts — unlocking one page unlocks the other.
 */
import { FX_PAGE, FX_TF_MINUTES, cleanRows, type FxBaseTf, type FxRow } from "@/lib/forex/bars";
import type { FxView } from "@/lib/forex/alerts";
import type { FxDayUsage } from "@/lib/forex/usage";
import { fxLack, fxOlderRaw, fxTooOld, type FxBlock, type FxLack, type FxNeed } from "./plan";

export { readKey, writeKey } from "@/app/alerts/lib/client";

export class FxError extends Error {
  constructor(message: string, public status: number, public limit: "minute" | "day" | null = null) {
    super(message);
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); reject(new DOMException("aborted", "AbortError")); }, { once: true });
  });

// ─── Candles kept on this device ─────────────────────────────
const DB = "fx-candles";
const STORE = "rows";
/** Rows kept per pair and timeframe (1h: about nine years) */
const MAX_STORED = 60_000;
/** Newest candles fetched this recently are not fetched again */
const FRESH_MS = 45_000;

interface Stored {
  /** "EURUSD|1h" */
  id: string;
  rows: FxRow[];
  /** When the newest candles were fetched */
  savedAt: number;
  /** The provider has nothing older than the first row */
  full?: boolean;
}

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(id: string): Promise<Stored | null> {
  try {
    const d = await db();
    return await new Promise((resolve) => {
      const req = d.transaction(STORE).objectStore(STORE).get(id);
      req.onsuccess = () => resolve((req.result as Stored) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null; // private window / storage blocked: nothing is kept, every chart has to be fetched
  }
}

async function idbPut(rec: Stored): Promise<void> {
  try {
    const d = await db();
    await new Promise<void>((resolve) => {
      const tx = d.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(rec);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => resolve();
    });
  } catch {
    /* not kept */
  }
}

const blockOf = (rows: FxRow[], savedAt: number, full: boolean): FxBlock =>
  ({ rows: rows.length, first: rows.length ? rows[0][0] : null, last: rows.length ? rows[rows.length - 1][0] : null, savedAt, full });

/** What is kept on this device, per pair and timeframe ("EURUSD|1h") */
export async function listFxStore(): Promise<(FxBlock & { pair: string; tf: FxBaseTf })[]> {
  try {
    const d = await db();
    const all = await new Promise<Stored[]>((resolve) => {
      const req = d.transaction(STORE).objectStore(STORE).getAll();
      req.onsuccess = () => resolve((req.result as Stored[]) ?? []);
      req.onerror = () => resolve([]);
    });
    return all.map((s) => {
      const [pair, tf] = s.id.split("|");
      return { pair, tf: tf as FxBaseTf, ...blockOf(s.rows, s.savedAt, !!s.full) };
    });
  } catch {
    return [];
  }
}

/** Forget the candles kept on this device (all pairs) */
export async function clearFxStore(): Promise<void> {
  try {
    const d = await db();
    await new Promise<void>((resolve) => {
      const tx = d.transaction(STORE, "readwrite");
      tx.objectStore(STORE).clear();
      tx.oncomplete = tx.onerror = () => resolve();
    });
  } catch {
    /* nothing to clear */
  }
}

// ─── Loading ─────────────────────────────────────────────────
interface Page {
  rows: FxRow[];
  oldest: number | null;
  more: boolean;
  creditsLeft: number | null;
  usage: FxDayUsage | null;
}

export interface FxProgress {
  bars: number;
  /** Out of credits for this minute — waiting to continue */
  waiting: boolean;
}

async function fetchPage(key: string, pair: string, tf: FxBaseTf, limit: number, end: number | undefined, signal: AbortSignal, onWait: (waiting: boolean) => void): Promise<Page> {
  const q = new URLSearchParams({ pair, tf, limit: String(limit) });
  if (end !== undefined) q.set("end", String(end));
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`/api/forex?${q}`, { headers: { "x-alerts-key": key }, cache: "no-store", signal });
    } catch (err) {
      if (signal.aborted) throw err;
      throw new FxError("ติดต่อ server ไม่ได้ — ตรวจอินเทอร์เน็ตแล้วลองใหม่", 0);
    }
    const json = (await res.json().catch(() => ({}))) as Partial<Page> & { error?: string; limit?: "minute" | "day" | null };
    if (res.ok) {
      onWait(false);
      return { rows: json.rows ?? [], oldest: json.oldest ?? null, more: !!json.more, creditsLeft: json.creditsLeft ?? null, usage: json.usage ?? null };
    }
    // The per-minute allowance refills by itself: wait and go on (a few times)
    if (res.status === 429 && json.limit === "minute" && attempt < 6) {
      onWait(true);
      await sleep(15_000, signal);
      continue;
    }
    throw new FxError(json.error || `โหลดข้อมูลไม่สำเร็จ (HTTP ${res.status})`, res.status, json.limit ?? null);
  }
}

/**
 * "cache": only what the device has — no request, no credit.
 * "fill": fetch what is lacking (older candles; newer ones only when whole new candles exist).
 * "refresh": also bring the newest candles up to date (the one in progress included).
 */
export type FxLoadMode = "cache" | "fill" | "refresh";

export interface FxLoad {
  /** The candles asked for that the device now has, oldest first */
  rows: FxRow[];
  /** Requests this load made */
  credits: number;
  /** Today's count of spent credits after the last request (null: no request, or the server could not count) */
  usage: FxDayUsage | null;
  /** What the device keeps for this pair and timeframe now */
  block: FxBlock;
  /** What is still lacking (nothing after a completed fetch, unless the provider has no more) */
  lack: FxLack;
}

/**
 * Candles of a provider timeframe for a need, from what is kept on this device. Only "fill" and "refresh"
 * contact the provider, and only for what the device lacks; what they bring is kept for the next time.
 */
export async function loadFxRows(
  key: string, pair: string, need: FxNeed, mode: FxLoadMode, signal: AbortSignal, onProgress?: (p: FxProgress) => void,
): Promise<FxLoad> {
  const tf = need.tf;
  const id = `${pair}|${tf}`;
  const tfMs = FX_TF_MINUTES[tf] * 60_000;
  const hit = await idbGet(id);
  let rows = hit?.rows ?? [];
  let full = !!hit?.full;
  let savedAt = hit?.savedAt ?? 0;
  let credits = 0;
  let usage: FxDayUsage | null = null;
  let waiting = false;
  const report = () => onProgress?.({ bars: rows.length, waiting });
  const page = async (limit: number, end?: number) => {
    const p = await fetchPage(key, pair, tf, limit, end, signal, (w) => { waiting = w; report(); });
    credits++;
    usage = p.usage ?? usage;
    return p;
  };

  if (mode !== "cache") {
    try {
      // 1) Newer than what is kept
      if (rows.length) {
        const last = rows[rows.length - 1][0];
        const wanted = need.to === null || need.to > last;
        const newer = mode === "refresh" ? wanted && Date.now() - savedAt >= FRESH_MS : fxLack(need, blockOf(rows, savedAt, full), Date.now()).newer;
        if (newer && fxTooOld(last, tf, Date.now())) {
          rows = []; // too far behind to join: start over
          full = false;
        } else if (newer) {
          rows = cleanRows([...rows, ...(await page(Math.ceil((Date.now() - last) / tfMs) + 3)).rows]);
          savedAt = Date.now();
        }
        report();
      }

      // 2) Older, until there are enough
      for (let guard = 0; guard < 24 && rows.length < MAX_STORED; guard++) {
        const raw = fxOlderRaw(need, rows.length ? rows[0][0] : null, rows.length, full, Date.now());
        if (raw <= 0) break;
        const fresh = rows.length === 0;
        const p = await page(Math.min(FX_PAGE, raw), fresh ? undefined : rows[0][0] - 1000);
        if (fresh) savedAt = Date.now();
        const before = rows.length;
        rows = cleanRows([...p.rows, ...rows]);
        report();
        if (!p.more || rows.length === before) full = true;
      }
    } finally {
      // Whatever was paid for is kept, also when a later request failed
      if (credits > 0 && rows.length) {
        full = full && rows.length <= MAX_STORED;
        rows = rows.slice(-MAX_STORED);
        await idbPut({ id, rows, savedAt, full });
      }
    }
  }

  const block = blockOf(rows, savedAt, full);
  const from = need.from;
  const out = from !== undefined ? rows.filter((r) => r[0] >= from && (need.to === null || r[0] <= need.to)) : rows.slice(-(need.count ?? 0));
  return { rows: out, credits, usage, block, lack: fxLack(need, block, Date.now()) };
}

// ─── Alerts ──────────────────────────────────────────────────
/** Every action answers with the fresh view of the page */
export async function fxAlertsCall<T = unknown>(key: string, action: string, body: Record<string, unknown> = {}): Promise<T & { view: FxView }> {
  let res: Response;
  try {
    res = await fetch("/api/forex/alerts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-alerts-key": key },
      body: JSON.stringify({ ...body, action }),
      cache: "no-store",
    });
  } catch {
    throw new FxError("ติดต่อ server ไม่ได้ — ตรวจอินเทอร์เน็ตแล้วลองใหม่", 0);
  }
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new FxError(json.error || `ทำรายการไม่สำเร็จ (HTTP ${res.status})`, res.status);
  return json as T & { view: FxView };
}
