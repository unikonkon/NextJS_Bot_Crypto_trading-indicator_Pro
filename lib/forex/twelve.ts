/**
 * Forex candles from Twelve Data (TWELVE_DATA_API_KEY). Server only.
 *
 * Measured on the free plan (2026-12-14): 8 credits a minute and 800 a day, one credit per request of up to
 * 5,000 candles; times come back in Sydney time unless timezone=UTC is asked; forex rows have no volume;
 * candles are also returned for Saturday and Sunday (dropped here — the market is closed);
 * `end_date` is inclusive; 1h history reaches back several years, not to 2015.
 *
 * This is the only file that knows the provider: a broker's data feed (phase C) replaces it behind the same
 * functions.
 */
import { FX_PAGE, cleanRows, rawFor, type FxBaseTf, type FxRow } from "./bars";
import type { FxPair } from "./pairs";

const TD = "https://api.twelvedata.com";
const TD_INTERVAL: Record<FxBaseTf, string> = { "5m": "5min", "15m": "15min", "30m": "30min", "1h": "1h" };

export class FxDataError extends Error {
  constructor(message: string, public status = 502, /** Out of credits: "minute" passes by itself, "day" at 00:00 UTC */ public limit: "minute" | "day" | null = null) {
    super(message);
  }
}

const apiKey = () => process.env.TWELVE_DATA_API_KEY?.trim() || "";
export const fxDataReady = () => !!apiKey();

/** Credits the answered requests cost since the last `takeFxSpent()` — the day counter (./usage) adds them up */
let spent = 0;
export function takeFxSpent(): number {
  const n = spent;
  spent = 0;
  return n;
}

/** "2026-12-14 08:00:00" (UTC) */
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const parseTime = (s: string) => Date.parse(`${s.length <= 10 ? `${s} 00:00:00` : s}`.replace(" ", "T") + "Z");

async function td(path: string, query: Record<string, string>): Promise<{ json: Record<string, unknown>; creditsLeft: number | null }> {
  const key = apiKey();
  if (!key) throw new FxDataError("ยังไม่ได้ตั้ง TWELVE_DATA_API_KEY บน server", 503);
  let res: Response;
  try {
    res = await fetch(`${TD}/${path}?${new URLSearchParams({ ...query, apikey: key })}`, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  } catch (err) {
    throw new FxDataError(`ติดต่อ Twelve Data ไม่ได้: ${err instanceof Error ? err.message : String(err)}`);
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const left = Number(res.headers.get("api-credits-left"));
  const code = typeof json.code === "number" ? json.code : res.status;
  if (code === 429) {
    const day = /\bday\b|daily/i.test(String(json.message ?? ""));
    throw new FxDataError(day ? "โควตา Twelve Data ของวันนี้หมดแล้ว (800 ครั้งต่อวัน) — เริ่มนับใหม่ 07:00 น." : "โควตา Twelve Data ของนาทีนี้หมดแล้ว (8 ครั้งต่อนาที) — ลองใหม่ในอีกสักครู่", 429, day ? "day" : "minute");
  }
  if (!res.ok || (typeof json.code === "number" && json.code >= 400)) {
    throw new FxDataError(`Twelve Data: ${String(json.message ?? `HTTP ${res.status}`).slice(0, 200)}`, code === 404 ? 404 : 502);
  }
  // Only answered requests are counted (a refused one spends nothing); the provider says what each one cost
  const cost = Number(res.headers.get("api-credits-request"));
  spent += cost > 0 ? cost : 1;
  return { json, creditsLeft: Number.isFinite(left) && res.headers.has("api-credits-left") ? left : null };
}

export interface FxPage {
  /** Market-hours candles, oldest first */
  rows: FxRow[];
  /** Open time of the oldest candle the provider sent, weekend included — page further back from just before it */
  oldest: number | null;
  /** false: the provider has nothing older */
  more: boolean;
  /** Credits left in this minute (null when the provider did not say) */
  creditsLeft: number | null;
}

/** One request: up to `limit` candles ending at `endMs` (default: now) */
export async function fxPage(pair: FxPair, tf: FxBaseTf, limit: number, endMs?: number): Promise<FxPage> {
  const size = Math.max(1, Math.min(FX_PAGE, Math.floor(limit)));
  const query: Record<string, string> = { symbol: pair.symbol, interval: TD_INTERVAL[tf], outputsize: String(size), timezone: "UTC" };
  if (endMs !== undefined) query.end_date = stamp(endMs);
  let json: Record<string, unknown>;
  let creditsLeft: number | null;
  try {
    ({ json, creditsLeft } = await td("time_series", query));
  } catch (err) {
    // Asking for a range before the provider's history starts
    if (err instanceof FxDataError && err.status === 404) return { rows: [], oldest: null, more: false, creditsLeft: null };
    throw err;
  }
  const values = Array.isArray(json.values) ? (json.values as Record<string, string>[]) : [];
  const raw: FxRow[] = values.map((v) => [parseTime(String(v.datetime)), +v.open, +v.high, +v.low, +v.close]);
  let oldest: number | null = null;
  for (const r of raw) if (Number.isFinite(r[0]) && (oldest === null || r[0] < oldest)) oldest = r[0];
  return { rows: cleanRows(raw), oldest, more: raw.length >= size, creditsLeft };
}


/**
 * The latest `total` market-hours candles (the one in progress included), oldest first.
 * Stops after `maxPages` requests — each one costs a credit.
 */
export async function fxLatest(pair: FxPair, tf: FxBaseTf, total: number, maxPages = 3): Promise<{ rows: FxRow[]; pages: number; creditsLeft: number | null }> {
  let all: FxRow[] = [];
  let end: number | undefined;
  let pages = 0;
  let creditsLeft: number | null = null;
  while (all.length < total && pages < maxPages) {
    const page = await fxPage(pair, tf, rawFor(total - all.length, tf), end);
    pages++;
    creditsLeft = page.creditsLeft;
    all = cleanRows([...page.rows, ...all]);
    if (!page.more || page.oldest === null) break;
    end = page.oldest - 1000;
  }
  return { rows: all.slice(-total), pages, creditsLeft };
}

export interface FxUsage {
  minuteUsed: number;
  minuteLimit: number;
  dayUsed: number;
  dayLimit: number;
}

/** What the key has used (this call costs one credit itself) */
export async function fxUsage(): Promise<FxUsage> {
  const { json } = await td("api_usage", {});
  return {
    minuteUsed: Number(json.current_usage) || 0, minuteLimit: Number(json.plan_limit) || 0,
    dayUsed: Number(json.daily_usage) || 0, dayLimit: Number(json.plan_daily_limit) || 0,
  };
}
