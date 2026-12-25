/** Daily closes for the "hold the set by BTC's line" page: BTC with its run-in, and every coin on BTC's days */
import { HOLD_LENGTHS, type DayClose } from "@/lib/btc-hold";
import { BTC_FILTER } from "@/lib/engine/types";
import type { KlineData } from "@/lib/types/kline";
import { fetchKlinesRange, normalizeKlines } from "../../lib/kline-fetch";
import { isKeepEnabled, loadRangeStored } from "../../lib/kline-store";

const DAY = 86_400_000;
/** Coins downloaded at the same time */
const AT_ONCE = 4;
/** A coin whose last candle is older than this is no longer traded */
const STOPPED_DAYS = 3;

export interface HoldBars {
  btc: DayClose[];
  /** pair → close on every day of `btc` (NaN before its first candle; a missing day keeps the price before it) */
  coins: Record<string, Float64Array>;
  /** Pairs left out: not listed yet on the first day, or no longer traded */
  dropped: string[];
  from: number;
}

async function daily(symbol: string, start: number, end: number, signal: AbortSignal): Promise<KlineData[]> {
  if (!isKeepEnabled()) return normalizeKlines(await fetchKlinesRange(symbol, "1d", start, end, signal));
  const { rows, use } = await loadRangeStored(symbol, "1d", start, end, signal, undefined, { closedOnly: true });
  // Old bars alone would say where BTC was, not where it is
  if (use.stale) throw new Error(use.stale);
  return rows;
}

export async function loadHoldBars(symbols: string[], from: number, signal: AbortSignal, onProgress: (done: number) => void): Promise<HoldBars> {
  const now = Date.now();
  const closed = (rows: KlineData[]) => rows.filter((k) => k.closeTime < now);
  const btcFrom = from - (Math.max(...HOLD_LENGTHS) + 5) * DAY;
  const rows: Record<string, KlineData[]> = {};
  let done = 0;
  const load = async (symbol: string, start: number) => {
    const got = closed(await daily(symbol, start, now, signal));
    onProgress(++done);
    return got;
  };
  const btcRows = await load(BTC_FILTER.symbol, btcFrom);
  const queue = symbols.filter((s) => s !== BTC_FILTER.symbol);
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
    for (let s = queue.shift(); s; s = queue.shift()) rows[s] = await load(s, from);
  }));
  rows[BTC_FILTER.symbol] = btcRows;

  const btc = btcRows.map((k) => ({ time: k.openTime, close: +k.close }));
  const lastDay = btc[btc.length - 1]?.time ?? 0;
  const coins: Record<string, Float64Array> = {};
  const dropped: string[] = [];
  for (const s of symbols) {
    const own = rows[s];
    const first = own.find((k) => k.openTime >= from);
    if (!first || first.openTime > from || lastDay - own[own.length - 1].openTime > STOPPED_DAYS * DAY) { dropped.push(s); continue; }
    const at = new Map(own.map((k) => [k.openTime, +k.close]));
    let last = NaN;
    coins[s] = Float64Array.from(btc, (k) => (last = at.get(k.time) ?? last));
  }
  return { btc, coins, dropped, from };
}
