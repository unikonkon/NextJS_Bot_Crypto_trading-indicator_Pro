import { INTERVAL_MINUTES, parseKline, type BinanceKlineRaw, type Interval, type KlineData } from "@/lib/types/kline";

/** Downloading and parsing candlestick bars (no React) — shared by the chart, batch runs and the local cache */
const PAGE = 1000;

/** Sort ascending and drop duplicate openTimes (charts require strictly increasing time) */
export function normalizeKlines(rows: KlineData[]): KlineData[] {
  const sorted = [...rows].sort((a, b) => a.openTime - b.openTime);
  const out: KlineData[] = [];
  for (const k of sorted) {
    if (!Number.isFinite(k.openTime) || !Number.isFinite(+k.close)) continue;
    if (out.length && out[out.length - 1].openTime === k.openTime) out[out.length - 1] = k;
    else out.push(k);
  }
  return out;
}

async function fetchPage(params: Record<string, string>, signal: AbortSignal): Promise<KlineData[]> {
  const res = await fetch(`/api/klines?${new URLSearchParams(params)}`, { signal });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  const raw: BinanceKlineRaw[] = await res.json();
  return raw.map(parseKline);
}

/**
 * The latest `limit` bars of `interval`, paging backwards (shared by the chart and multi-coin runs).
 * `before`: only bars that opened at or before this time — to extend bars already held further back.
 */
export async function fetchLatestKlines(
  symbol: string, interval: string, limit: number, signal: AbortSignal, onProgress?: (n: number) => void, before?: number,
): Promise<KlineData[]> {
  const all: KlineData[] = [];
  let endTime = before;
  while (all.length < limit) {
    const want = Math.min(PAGE, limit - all.length);
    const params: Record<string, string> = { symbol, interval, limit: String(want) };
    if (endTime !== undefined) params.endTime = String(endTime);
    const page = await fetchPage(params, signal);
    if (page.length === 0) break;
    all.unshift(...page);
    onProgress?.(all.length);
    if (page.length < want) break;
    endTime = page[0].openTime - 1;
  }
  return all;
}

/** Requests in flight at once when a long range is downloaded */
const PARALLEL = 4;

/**
 * Every bar of `interval` between start and end (shared by the main data, the trend filter and the test lab).
 * The first page finds where the data really begins (a coin listed later than `start`); the rest of the range is
 * split into page-sized slices downloaded a few at a time. Bars come back in time order.
 */
export async function fetchKlinesRange(
  symbol: string, interval: string, start: number, end: number, signal: AbortSignal, onProgress?: (n: number) => void,
): Promise<KlineData[]> {
  if (start >= end) return [];
  const first = await fetchPage({ symbol, interval, limit: String(PAGE), startTime: String(start), endTime: String(end) }, signal);
  let count = first.length;
  if (count) onProgress?.(count);
  if (count < PAGE) return first;
  const from = first[count - 1].closeTime + 1;
  if (from >= end) return first;

  // Monthly bars have no fixed length → plain paging
  const tfMs = interval === "1M" ? 0 : (INTERVAL_MINUTES[interval as Interval] ?? 0) * 60_000;
  if (!tfMs) {
    const all = [...first];
    let cur = from;
    while (cur < end) {
      const page = await fetchPage({ symbol, interval, limit: String(PAGE), startTime: String(cur), endTime: String(end) }, signal);
      if (page.length === 0) break;
      all.push(...page);
      onProgress?.(all.length);
      const last = page[page.length - 1].closeTime;
      if (last >= end || page.length < PAGE) break;
      cur = last + 1;
    }
    return all;
  }

  // A slice of PAGE bar lengths never holds more than PAGE bars
  const span = PAGE * tfMs;
  const slices: [number, number][] = [];
  for (let s = from; s < end; s += span) slices.push([s, Math.min(end, s + span - 1)]);
  const pages = new Array<KlineData[]>(slices.length);
  let next = 0;
  let failed = false;
  const work = async () => {
    while (next < slices.length && !failed) {
      const i = next++;
      try {
        pages[i] = await fetchPage({ symbol, interval, limit: String(PAGE), startTime: String(slices[i][0]), endTime: String(slices[i][1]) }, signal);
      } catch (err) {
        failed = true;
        throw err;
      }
      count += pages[i].length;
      onProgress?.(count);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, slices.length) }, work));
  return first.concat(...pages);
}

export function parseCsv(text: string): KlineData[] {
  return text.trim().split("\n").slice(1).map((line) => {
    const c = line.split(",");
    return {
      openTime: new Date(c[0]).getTime(),
      open: c[1],
      high: c[2],
      low: c[3],
      close: c[4],
      volume: c[5],
      closeTime: new Date(c[6]).getTime(),
      quoteAssetVolume: c[7],
      numberOfTrades: parseInt(c[8], 10),
      takerBuyBaseVolume: c[9],
      takerBuyQuoteVolume: c[10],
    };
  });
}
