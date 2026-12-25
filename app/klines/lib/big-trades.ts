import type { Trade } from "@/lib/engine/types";

export interface BigTrades {
  trades: number;
  /** Total return as tested, %, and what is left of it without the single best trade */
  ret: number;
  withoutBest: number;
  /** How many of the best trades hold the whole profit: without them nothing is left */
  carry: number;
}

/**
 * How much of a profit rests on a few trades: the compounded return with the best trades taken out, one after
 * another. Null when there is no profit, or too few trades to say anything.
 */
export function bigTrades(totalReturnPct: number, trades: Trade[]): BigTrades | null {
  if (!(totalReturnPct > 0) || trades.length < 5) return null;
  const gains = trades.map((t) => 1 + (t.size * t.pnlPct) / 100).sort((a, b) => b - a);
  let equity = 1 + totalReturnPct / 100;
  let withoutBest = totalReturnPct;
  let carry = 0;
  while (carry < gains.length && equity > 1 && gains[carry] > 1) {
    equity /= gains[carry++];
    if (carry === 1) withoutBest = (equity - 1) * 100;
  }
  return { trades: trades.length, ret: totalReturnPct, withoutBest, carry };
}
