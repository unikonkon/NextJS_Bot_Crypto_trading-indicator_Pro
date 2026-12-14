/**
 * Forex trading costs on top of the engine, which only knows a fee in % per side. Pure.
 *
 *   spread   charged by the engine: the pips of one round trip are converted to % of a reference price
 *   swap     not known to the engine — estimated afterwards from the nights each trade was held
 */
import type { Trade } from "@/lib/engine/types";
import { swapNights } from "./calendar";
import type { FxPair } from "./pairs";

/**
 * Engine fee per side (%) that makes one round trip cost `pips`.
 * The engine takes 2 × fee off every trade in % of its entry price, so the conversion is exact at `refPrice`
 * and off by the same ratio as the price moves away from it (a few % of an already small cost).
 */
export function pipsToFeePct(pips: number, pair: FxPair, refPrice: number): number {
  if (!(pips > 0) || !(refPrice > 0)) return 0;
  return ((pips * pair.pip) / refPrice) * 100 / 2;
}

/** Price the cost is converted at: the median close of the tested candles */
export function refPriceOf(closes: ArrayLike<number>, from = 0): number {
  const v: number[] = [];
  for (let i = Math.max(0, from); i < closes.length; i++) if (closes[i] > 0) v.push(closes[i]);
  if (!v.length) return 0;
  v.sort((a, b) => a - b);
  return v[v.length >> 1];
}

/** Result of a trade in pips, before costs */
export function tradePips(t: Pick<Trade, "side" | "entryPrice" | "exitPrice">, pair: FxPair): number {
  return ((t.side === "long" ? t.exitPrice - t.entryPrice : t.entryPrice - t.exitPrice) / pair.pip);
}

export interface PipStats {
  trades: number;
  /** Sum of every trade, after the round-trip cost */
  netPips: number;
  avgPips: number;
  bestPips: number;
  worstPips: number;
  /** Nights held in total (Wednesday counts three) */
  nights: number;
  /** Estimated swap over all trades in pips (negative = paid) */
  swapPips: number;
}

/**
 * The backtest's trades in pips. `swapLong` / `swapShort`: pips per night for a position of that side as the
 * broker quotes it (negative = you pay). Each trade counts the same size, like the pip totals brokers show.
 */
export function pipStats(trades: Trade[], pair: FxPair, costPips: number, swapLong = 0, swapShort = 0): PipStats {
  const s: PipStats = { trades: trades.length, netPips: 0, avgPips: 0, bestPips: 0, worstPips: 0, nights: 0, swapPips: 0 };
  if (!trades.length) return s;
  s.bestPips = -Infinity;
  s.worstPips = Infinity;
  for (const t of trades) {
    const pips = tradePips(t, pair) - Math.max(0, costPips);
    s.netPips += pips;
    if (pips > s.bestPips) s.bestPips = pips;
    if (pips < s.worstPips) s.worstPips = pips;
    const nights = swapNights(t.entryTime, t.exitTime);
    s.nights += nights;
    s.swapPips += nights * (t.side === "long" ? swapLong : swapShort);
  }
  s.avgPips = s.netPips / trades.length;
  return s;
}
