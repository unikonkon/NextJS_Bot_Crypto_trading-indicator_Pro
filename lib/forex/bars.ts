/**
 * Forex candles in the shape the engine takes (KlineData). Pure — shared by the server and the pages.
 *
 * The data provider is only asked for 5m / 15m / 30m / 1h candles. Larger timeframes are built here from the
 * 1h candles on the trading-day boundary (17:00 New York): the provider's own daily candles follow the Sydney
 * calendar day and include the weekend, which no forex chart uses.
 */
import type { HtfInterval } from "@/lib/engine/types";
import type { KlineData } from "@/lib/types/kline";
import { fxBucket, isFxOpen, nextFxOpen } from "./calendar";

/** Timeframes the provider serves */
export type FxBaseTf = "5m" | "15m" | "30m" | "1h";
export type FxTf = FxBaseTf | "2h" | "4h" | "1d" | "1w";

export const FX_TFS: FxTf[] = ["5m", "15m", "30m", "1h", "2h", "4h", "1d", "1w"];
export const FX_TF_MINUTES: Record<FxTf, number> = { "5m": 5, "15m": 15, "30m": 30, "1h": 60, "2h": 120, "4h": 240, "1d": 1440, "1w": 10080 };
/** Candles loaded to build one candle of the timeframe */
export const FX_BASE: Record<FxTf, { tf: FxBaseTf; factor: number }> = {
  "5m": { tf: "5m", factor: 1 }, "15m": { tf: "15m", factor: 1 }, "30m": { tf: "30m", factor: 1 }, "1h": { tf: "1h", factor: 1 },
  "2h": { tf: "1h", factor: 2 }, "4h": { tf: "1h", factor: 4 }, "1d": { tf: "1h", factor: 24 }, "1w": { tf: "1h", factor: 120 },
};
/** Timeframes offered for the big-trend filter (all built from 1h candles) */
export const FX_HTF: HtfInterval[] = ["4h", "1d", "1w"];

/** Timeframes the server can follow for alerts — 1w is left out: it would need years of 1h candles at every evaluation */
export const FX_ALERT_TFS: FxTf[] = ["5m", "15m", "30m", "1h", "2h", "4h", "1d"];
/** Few on purpose: every evaluation spends credits of the data key (800 a day on the free plan) */
export const FX_MAX_WATCHES = 5;

export const isFxTf = (v: unknown): v is FxTf => typeof v === "string" && (FX_TFS as string[]).includes(v);

/** Most candles one data request (one credit) returns */
export const FX_PAGE = 5000;
const weekendBars = (tf: FxBaseTf) => Math.ceil((48 * 60) / FX_TF_MINUTES[tf]);
/**
 * Candles to ask for when `bars` market-hours candles are wanted: the provider also sends the weekends
 * (2 days in 7), and the range may hold one weekend more than the average.
 */
export const rawFor = (bars: number, tf: FxBaseTf) => Math.min(FX_PAGE, Math.ceil(bars * 1.4) + weekendBars(tf) + 12);
/** Market-hours candles of `tf` one request is sure to return */
export const fxBarsPerCredit = (tf: FxBaseTf) => Math.floor((FX_PAGE - weekendBars(tf) - 12) / 1.4);

/** One candle as the API sends it: open time (ms), open, high, low, close */
export type FxRow = [number, number, number, number, number];

function kline(openTime: number, closeTime: number, o: number, h: number, l: number, c: number): KlineData {
  return {
    openTime, closeTime, open: String(o), high: String(h), low: String(l), close: String(c),
    // The forex market has no central volume
    volume: "0", quoteAssetVolume: "0", numberOfTrades: 0, takerBuyBaseVolume: "0", takerBuyQuoteVolume: "0",
  };
}

/** Oldest first, one row per open time, market hours only */
export function cleanRows(rows: FxRow[]): FxRow[] {
  const sorted = rows.filter((r) => Number.isFinite(r[0]) && r[4] > 0 && isFxOpen(r[0])).sort((a, b) => a[0] - b[0]);
  const out: FxRow[] = [];
  for (const r of sorted) {
    if (out.length && out[out.length - 1][0] === r[0]) out[out.length - 1] = r;
    else out.push(r);
  }
  return out;
}

/** Candles of a provider timeframe, as loaded */
export function baseKlines(rows: FxRow[], tf: FxBaseTf): KlineData[] {
  const tfMs = FX_TF_MINUTES[tf] * 60_000;
  return rows.map(([t, o, h, l, c]) => kline(t, t + tfMs - 1, o, h, l, c));
}

/**
 * Candles of a larger timeframe built from 1h rows (oldest first).
 * `stretch`: for the big-trend filter. A candle that ends when the market closes for the weekend is treated as
 * ending when it reopens — the engine drops a filter state that is older than two candle lengths, which would
 * otherwise blank the filter for the first candles of every week. Nothing is seen earlier than it happened.
 */
export function aggregateRows(rows: FxRow[], tf: FxTf, opts: { stretch?: boolean } = {}): KlineData[] {
  const minutes = FX_TF_MINUTES[tf];
  const out: KlineData[] = [];
  let cur: { open: number; end: number; o: number; h: number; l: number; c: number } | null = null;
  const flush = () => {
    if (!cur) return;
    const end = opts.stretch ? nextFxOpen(cur.end) : cur.end;
    out.push(kline(cur.open, end - 1, cur.o, cur.h, cur.l, cur.c));
  };
  for (const [t, o, h, l, c] of rows) {
    const b = fxBucket(t, minutes);
    if (!cur || cur.open !== b.open) {
      flush();
      cur = { open: b.open, end: b.end, o, h, l, c };
    } else {
      if (h > cur.h) cur.h = h;
      if (l < cur.l) cur.l = l;
      cur.c = c;
    }
  }
  flush();
  // The rows usually start in the middle of a candle: that first one would have a wrong open, high and low
  if (out.length > 1 && rows[0][0] !== out[0].openTime) out.shift();
  return out;
}

/** Candles of any forex timeframe from the rows of its base timeframe */
export function fxKlines(rows: FxRow[], tf: FxTf): KlineData[] {
  const base = FX_BASE[tf];
  return base.factor === 1 ? baseKlines(rows, base.tf) : aggregateRows(rows, tf);
}

/** When the candle that holds `ms` ends; when the market is closed then, the end of the first candle after it reopens */
export function fxBarEnd(ms: number, tf: FxTf): number {
  return fxBucket(nextFxOpen(ms), FX_TF_MINUTES[tf]).end;
}
