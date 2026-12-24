"use client";

/**
 * Candlestick bars stored in the local database (IndexedDB — durable site data, not a cache):
 * one contiguous block per coin + timeframe, any number of coins, until the browser's quota is full.
 * Loading a coin again only downloads the bars that are new since it was stored. A block is replaced only when
 * it is so far behind that catching up costs more bars than it holds; otherwise coins and timeframes are
 * deleted from /saved.
 */
import { INTERVAL_MINUTES, parseKline, type BinanceKlineRaw, type Interval, type KlineData } from "@/lib/types/kline";
import { dbGet, dbGetAll, transact } from "@/lib/saved/db";
import { fetchKlinesRange, fetchLatestKlines, normalizeKlines } from "./kline-fetch";

/** localStorage key of the on/off setting (JSON boolean — shared with useLocalState) */
export const KEEP_BARS_KEY = "klines.keepBars";
/** Newest bars stored per coin + timeframe */
export const MAX_STORED_BARS = 300_000;
/** Measured size of one stored bar (browsers do not report the size of a single record) */
export const BYTES_PER_BAR = 100;

export interface StoredBarsMeta {
  symbol: string;
  interval: string;
  bars: number;
  from: number;
  to: number;
  firstPrice: number;
  lastPrice: number;
  savedAt: number;
}

interface StoredBars {
  symbol: string;
  interval: string;
  /**
   * The block is complete from this time on: the start that was asked for (which can be before the first
   * bar the exchange has), or 0 once the exchange had nothing older.
   */
  coverFrom: number;
  rows: BinanceKlineRaw[];
}

/** How a load was served — shown in the data sheet */
export interface StoreUse {
  /** Bars taken from the local database / downloaded now */
  reused: number;
  fetched: number;
  /** Set when the update failed and the stored bars are shown as they are */
  stale?: string;
}

export function isKeepEnabled(): boolean {
  try {
    return window.localStorage.getItem(KEEP_BARS_KEY) !== "false";
  } catch {
    return false;
  }
}

const toRaw = (k: KlineData): BinanceKlineRaw =>
  [k.openTime, k.open, k.high, k.low, k.close, k.volume, k.closeTime, k.quoteAssetVolume, k.numberOfTrades, k.takerBuyBaseVolume, k.takerBuyQuoteVolume];

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

// ─── What is stored ──────────────────────────────────────────

/** Every stored coin + timeframe (coin A→Z, then smallest timeframe first) */
export async function listStoredBars(): Promise<StoredBarsMeta[]> {
  const all = await dbGetAll<StoredBarsMeta>("barsMeta");
  const minutes = (m: StoredBarsMeta) => INTERVAL_MINUTES[m.interval as Interval] ?? 0;
  return all.sort((a, b) => a.symbol.localeCompare(b.symbol) || minutes(a) - minutes(b));
}

/** Delete one timeframe of a coin, or (without `interval`) everything stored for the coin */
export async function deleteStoredBars(symbol: string, interval?: string): Promise<void> {
  const key: IDBValidKey | IDBKeyRange = interval ? [symbol, interval] : IDBKeyRange.bound([symbol, ""], [symbol, "￿"]);
  await transact(["bars", "barsMeta"], "readwrite", (s) => { s("bars").delete(key); s("barsMeta").delete(key); });
}

export async function clearStoredBars(): Promise<void> {
  await transact(["bars", "barsMeta"], "readwrite", (s) => { s("bars").clear(); s("barsMeta").clear(); });
}

export interface StorageInfo {
  /** Bytes this site uses / may use in the browser (everything it stores, not only bars) */
  usage: number;
  quota: number;
  /** The browser promised not to clear the data on its own when the disk runs low */
  persisted: boolean;
}

export async function storageInfo(): Promise<StorageInfo | null> {
  try {
    const est = await navigator.storage.estimate();
    if (!est.quota) return null;
    return { usage: est.usage ?? 0, quota: est.quota, persisted: (await navigator.storage.persisted?.()) ?? false };
  } catch {
    return null; // not supported
  }
}

/** Ask the browser to keep the data even when the disk runs low (it may decline) */
export async function requestPersist(): Promise<boolean> {
  try {
    return (await navigator.storage.persist?.()) ?? false;
  } catch {
    return false;
  }
}

// ─── Storing ─────────────────────────────────────────────────

const errorListeners = new Set<(msg: string) => void>();
/** Storing happens after the bars are already on screen — failures (quota full…) are reported here */
export function onStoreError(fn: (msg: string) => void): () => void {
  errorListeners.add(fn);
  return () => { errorListeners.delete(fn); };
}

let persistAsked = false;

async function read(symbol: string, interval: string): Promise<{ rows: KlineData[]; coverFrom: number } | null> {
  try {
    const rec = await dbGet<StoredBars>("bars", [symbol, interval]);
    if (!rec || !Array.isArray(rec.rows) || rec.rows.length === 0) return null;
    return { rows: rec.rows.map(parseKline), coverFrom: rec.coverFrom };
  } catch {
    return null; // stored bars are a shortcut — never block loading on them
  }
}

function write(symbol: string, interval: string, all: KlineData[], coverFrom: number) {
  if (all.length === 0) return;
  const { record, meta } = pack(symbol, interval, all.slice(-MAX_STORED_BARS).map(toRaw), all.length > MAX_STORED_BARS ? null : coverFrom);
  report(symbol, interval, transact(["bars", "barsMeta"], "readwrite", (s) => { s("bars").put(record); s("barsMeta").put(meta); }));
}

/** `coverFrom` null: older bars were dropped, so the block is complete only from its first bar on */
function pack(symbol: string, interval: string, rows: BinanceKlineRaw[], coverFrom: number | null): { record: StoredBars; meta: StoredBarsMeta } {
  const first = parseKline(rows[0]);
  const last = parseKline(rows[rows.length - 1]);
  return {
    record: { symbol, interval, coverFrom: coverFrom ?? first.openTime, rows },
    meta: {
      symbol, interval, bars: rows.length, from: first.openTime, to: last.openTime,
      firstPrice: +first.open, lastPrice: +last.close, savedAt: Date.now(),
    },
  };
}

function report(symbol: string, interval: string, saving: Promise<void>) {
  saving
    .then(() => {
      // Once there is something worth keeping, ask the browser not to clear it on its own
      if (!persistAsked) { persistAsked = true; void requestPersist(); }
    })
    .catch((err) => {
      const full = err instanceof DOMException && err.name === "QuotaExceededError";
      const msg = full
        ? `เก็บ ${symbol} ${interval} ลงเครื่องไม่ได้ — พื้นที่ของเว็บในเบราว์เซอร์เต็ม ลบเหรียญที่ไม่ใช้ได้ที่หน้า “ที่บันทึกไว้”`
        : `เก็บ ${symbol} ${interval} ลงเครื่องไม่สำเร็จ: ${message(err)}`;
      errorListeners.forEach((fn) => fn(msg));
    });
}

/**
 * Add bars downloaded while the page was open to the end of the stored block. Read and written in one transaction,
 * and skipped when they would leave a hole — the next load then downloads what is missing.
 */
export function appendStored(symbol: string, interval: string, fresh: KlineData[]) {
  if (fresh.length === 0) return;
  report(symbol, interval, transact(["bars", "barsMeta"], "readwrite", (s) => {
    const req = s("bars").get([symbol, interval]) as IDBRequest<StoredBars | undefined>;
    req.onsuccess = () => {
      const rec = req.result;
      if (!rec || !Array.isArray(rec.rows) || rec.rows.length === 0) return;
      const from = fresh[0].openTime;
      const end = rec.rows[rec.rows.length - 1][0];
      if (from > end || fresh[fresh.length - 1].openTime < end) return;
      let keep = rec.rows.length;
      while (keep > 0 && rec.rows[keep - 1][0] >= from) keep--;
      const all = rec.rows.slice(0, keep).concat(fresh.map(toRaw));
      const { record, meta } = pack(symbol, interval, all.slice(-MAX_STORED_BARS), all.length > MAX_STORED_BARS ? null : rec.coverFrom);
      s("bars").put(record);
      s("barsMeta").put(meta);
    };
  }));
}

// ─── Loading through the store ───────────────────────────────

/** Bars added on top of the ones already shown, so what is on screen keeps its positions (more than this → cut to size) */
const MAX_EXTRA = 1000;

/** Called with the stored bars when they can be shown while the newer ones are still downloading */
type OnCached = (rows: KlineData[]) => void;

/** Latest `limit` bars: stored bars + only what is new since they were stored (+ older bars when more are needed) */
export async function loadLatestStored(
  symbol: string, interval: Interval, limit: number, signal: AbortSignal, onProgress?: (n: number) => void, onCached?: OnCached,
): Promise<{ rows: KlineData[]; use: StoreUse }> {
  const tfMs = INTERVAL_MINUTES[interval] * 60_000;
  const hit = await read(symbol, interval);
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  const stored = hit?.rows ?? [];
  const last = stored[stored.length - 1];
  const showable = !!hit && (stored.length >= limit || hit.coverFrom === 0);
  if (showable) onCached?.(stored.slice(-limit));

  // Nothing stored, or catching up costs more than both the window wanted and the bars it would save → start over
  if (!hit || (Date.now() - last.openTime) / tfMs > Math.max(limit, stored.length)) {
    try {
      const rows = normalizeKlines(await fetchLatestKlines(symbol, interval, limit, signal, onProgress));
      write(symbol, interval, rows, rows.length < limit ? 0 : rows[0]?.openTime ?? 0);
      return { rows, use: { reused: 0, fetched: rows.length } };
    } catch (err) {
      if (signal.aborted || !hit) throw err;
      const rows = stored.slice(-limit);
      return { rows, use: { reused: rows.length, fetched: 0, stale: message(err) } };
    }
  }

  onProgress?.(stored.length);
  let merged = stored;
  let coverFrom = hit.coverFrom;
  try {
    // From the last stored bar on: it may still have been forming when it was stored
    const fresh = await fetchKlinesRange(symbol, interval, last.openTime, Date.now() + tfMs, signal);
    merged = normalizeKlines([...stored, ...fresh]);
    if (merged.length < limit && coverFrom > 0) {
      const want = limit - merged.length;
      const older = await fetchLatestKlines(symbol, interval, want, signal, (n) => onProgress?.(merged.length + n), merged[0].openTime - 1);
      merged = normalizeKlines([...older, ...merged]);
      coverFrom = older.length < want ? 0 : merged[0].openTime;
    }
  } catch (err) {
    if (signal.aborted) throw err;
    const rows = merged.slice(-limit);
    return { rows, use: { reused: rows.length, fetched: 0, stale: message(err) } };
  }
  write(symbol, interval, merged, coverFrom);
  const added = merged.length - stored.length;
  const rows = merged.slice(-(showable && added <= MAX_EXTRA ? limit + added : limit));
  const fetched = Math.min(rows.length, added);
  return { rows, use: { reused: rows.length - fetched, fetched } };
}

/**
 * Bars from `start` to `end`: the stored block is extended at whichever end is missing.
 * `closedOnly`: the caller only uses bars that closed by `end`, so a stored bar still open then needs no update.
 */
export async function loadRangeStored(
  symbol: string, interval: Interval, start: number, end: number, signal: AbortSignal, onProgress?: (n: number) => void,
  { onCached, closedOnly }: { onCached?: OnCached; closedOnly?: boolean } = {},
): Promise<{ rows: KlineData[]; use: StoreUse }> {
  const tfMs = INTERVAL_MINUTES[interval] * 60_000;
  const hit = await read(symbol, interval);
  const stored = hit?.rows ?? [];
  const first = stored[0];
  const last = stored[stored.length - 1];

  // The block must stay contiguous → a range away from it is joined by filling the hole, unless the hole is
  // larger than the block itself
  const hole = !hit ? Infinity : Math.max(first.openTime - end, start - last.openTime - tfMs, 0) / tfMs;
  if (!hit || hole > stored.length) {
    const rows = normalizeKlines(await fetchKlinesRange(symbol, interval, start, end, signal, onProgress));
    if (rows.length >= stored.length) write(symbol, interval, rows, start);
    return { rows, use: { reused: 0, fetched: rows.length } };
  }

  const needTail = closedOnly ? end > last.closeTime : end > last.openTime;
  if (onCached && needTail && start >= hit.coverFrom && !signal.aborted) {
    const rows = stored.filter((k) => k.openTime >= start && k.openTime <= end);
    if (rows.length) onCached(rows);
  }

  onProgress?.(stored.length);
  let merged = stored;
  let coverFrom = hit.coverFrom;
  let stale: string | undefined;
  try {
    if (start < coverFrom) {
      const head = await fetchKlinesRange(symbol, interval, start, first.openTime - 1, signal, (n) => onProgress?.(stored.length + n));
      merged = [...head, ...merged];
      coverFrom = start;
    }
    if (needTail) {
      const have = merged.length;
      const tail = await fetchKlinesRange(symbol, interval, last.openTime, end, signal, (n) => onProgress?.(have + n));
      merged = [...merged, ...tail];
    }
    // Nothing was missing → nothing to store
    if (merged !== stored) {
      merged = normalizeKlines(merged);
      write(symbol, interval, merged, coverFrom);
    }
  } catch (err) {
    if (signal.aborted) throw err;
    stale = message(err);
    merged = normalizeKlines(merged);
  }
  const rows = merged.filter((k) => k.openTime >= start && k.openTime <= end);
  if (rows.length === 0 && stale) throw new Error(stale);
  const known = new Set<number>();
  for (const k of stored) known.add(k.openTime);
  const reused = rows.reduce((n, k) => n + (known.has(k.openTime) ? 1 : 0), 0);
  return { rows, use: { reused, fetched: rows.length - reused, stale } };
}
