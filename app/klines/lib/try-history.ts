/**
 * Before / after on the chart page: every setup that produced a result is remembered, so a change can be compared
 * with the setup before it and taken back.
 */
import { isRuined } from "@/lib/engine/backtest";
import { withExtras } from "@/lib/engine/labels";
import type { BacktestConfig, BacktestResult, Bars, Params, Side } from "@/lib/engine/types";
import type { Interval } from "@/lib/types/kline";
import type { DataSource } from "./use-kline-data";

export interface ChartSetup {
  strategyId: string;
  params: Params;
  config: BacktestConfig;
  interval: Interval;
  /** Which bars it was tested on — restored together with the setup */
  source: DataSource;
}

export interface Snapshot extends ChartSetup {
  key: string;
  ret: number;
  dd: number;
  trades: number;
  winRate: number;
  ruined: boolean;
  hold: number;
  /** Evaluated period, and when it held a position — for the strip on the chart */
  from: number;
  to: number;
  spans: { from: number; to: number; side: Side }[];
}

export interface TryHistory {
  /** Market + data the results belong to: numbers of another one are not comparable */
  market: string;
  cur: Snapshot | null;
  prev: Snapshot[];
}

export const EMPTY_HISTORY: TryHistory = { market: "", cur: null, prev: [] };
const MAX_STEPS = 60;

export const setupKeyOf = (s: Pick<ChartSetup, "strategyId" | "params" | "config" | "interval">) =>
  `${s.strategyId}|${JSON.stringify(s.params)}|${JSON.stringify(s.config)}|${s.interval}`;

export function snapshot(setup: ChartSetup, r: BacktestResult, bars: Bars): Snapshot {
  return {
    ...setup, key: setupKeyOf(setup),
    ret: r.totalReturnPct, dd: r.maxDrawdownPct, trades: r.totalTrades, winRate: r.winRate, ruined: isRuined(r), hold: r.buyAndHoldPct,
    from: bars.time[Math.min(r.startIndex, bars.length - 1)], to: bars.time[bars.length - 1],
    spans: r.trades.map((t) => ({ from: t.entryTime, to: t.exitTime, side: t.side })),
  };
}

export type HistoryAction = { type: "settled"; market: string; snap: Snapshot } | { type: "undo" };

export function historyReducer(h: TryHistory, a: HistoryAction): TryHistory {
  if (a.type === "undo") {
    const last = h.prev[h.prev.length - 1];
    return last ? { ...h, cur: last, prev: h.prev.slice(0, -1) } : h;
  }
  if (a.market !== h.market || !h.cur) return { market: a.market, cur: a.snap, prev: [] };
  // The same setup again (newer bars, or back after an undo): only its numbers move
  if (a.snap.key === h.cur.key) return { ...h, cur: a.snap };
  return { ...h, cur: a.snap, prev: [...h.prev, h.cur].slice(-MAX_STEPS) };
}

export interface Verdict {
  tone: "up" | "down" | "flat";
  text: string;
}

/** The setups trade the same; only what is taken off for costs differs */
export function onlyCosts(a: ChartSetup, b: ChartSetup): boolean {
  const free = (s: ChartSetup) => setupKeyOf({ ...s, config: withExtras({ ...s.config, feesPct: 0, slippagePct: 0 }, { longHoldPct: 0 }) });
  return setupKeyOf(a) !== setupKeyOf(b) && free(a) === free(b);
}

/** The change in words. "Up" only when it ends in profit: a smaller loss is better, but nothing to celebrate */
export function compare(a: Snapshot, b: Snapshot): Verdict {
  // Taking a cost away makes no strategy better
  if (onlyCosts(a, b)) return { tone: "flat", text: "กลยุทธ์เหมือนเดิม ต่างกันแค่ต้นทุนที่หัก" };
  if (b.ruined) return { tone: "down", text: a.ruined ? "ยังเงินหมดเหมือนเดิม" : "แย่ลง: เงินหมดระหว่างทาง" };
  if (a.ruined) return { tone: b.ret > 0 ? "up" : "flat", text: b.ret > 0 ? "ดีขึ้น: ไม่หมดเงินแล้ว และจบที่กำไร" : "ดีขึ้น แต่ยังไม่กำไร: ไม่หมดเงินแล้ว" };
  const was = a.ret > 0;
  const now = b.ret > 0;
  const dRet = b.ret - a.ret;
  const dDd = b.dd - a.dd;
  const near = Math.max(0.5, Math.abs(a.ret) * 0.02);
  const g = Math.abs(dRet) < near ? 0 : Math.sign(dRet);
  const d = Math.abs(dDd) < 0.5 ? 0 : -Math.sign(dDd);
  const risk = d > 0 ? "ช่วงแย่สุดเบาลง" : d < 0 ? "ช่วงแย่สุดหนักขึ้น" : "";
  if (!g && !d) return { tone: "flat", text: "ผลแทบไม่ต่างจากเดิม" };
  const money = !g ? "กำไรขาดทุนเท่าเดิม"
    : g > 0 ? (!now ? "ขาดทุนน้อยลง" : was ? "กำไรมากขึ้น" : "พลิกเป็นกำไร")
    : now ? "กำไรน้อยลง" : was ? "พลิกเป็นขาดทุน" : "ขาดทุนมากขึ้น";
  const both = risk ? `${money} ${g && d && g !== d ? "แต่" : "และ"}${risk}` : money;
  // Money and risk going opposite ways is a trade-off — said as it is, without calling it better or worse
  if (g * d < 0) return { tone: "flat", text: both };
  if (g + d > 0) return now ? { tone: "up", text: `ดีขึ้น: ${both}` } : { tone: "flat", text: `ดีขึ้น แต่ยังไม่กำไร: ${both}` };
  return { tone: "down", text: `แย่ลง: ${both}` };
}

/** The two results cover clearly different periods (another timeframe needs a longer or shorter warm-up) */
export function differentPeriod(a: Snapshot, b: Snapshot): boolean {
  const len = Math.max(1, b.to - b.from);
  return Math.abs(a.from - b.from) > len * 0.05;
}
