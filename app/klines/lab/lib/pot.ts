/**
 * One pot of money over several coins: every coin gets the same share on the first day and trades it on its own
 * (nothing is moved between coins afterwards). The pot is then the average of the coins' equity curves.
 */
import type { TimeGrid } from "@/lib/engine/types";
import { INTERVAL_MINUTES, type Interval, type KlineData } from "@/lib/types/kline";
import { onGrid } from "@/lib/engine/backtest";
import type { LabDataset, LabWindow } from "./plan";

const DAY = 86_400_000;
/** Curve points stored per run (4 bytes each) — a larger run is measured every few days instead of daily */
const MAX_POINTS = 10_000_000;
/** Measured more rarely than this the worst fall would say little */
const MAX_STEP_DAYS = 7;

/** Equity curves of one coin on one timeframe, %, on the run's time grid */
export interface PotCurves {
  /** Buy at its first candle and hold */
  hold: Float32Array;
  /** `potKey` → curve (a backtest that failed is missing) */
  curves: Record<string, Float32Array>;
}

export const potKey = (s: string, f: string | null) => `${s}|${f ?? ""}`;
export function readPotKey(k: string): { s: string; f: string | null } {
  const [s, f] = k.split("|");
  return { s, f: f || null };
}

/** Timeframes tested on two coins or more — the ones that can be one pot */
export function potTfs(sets: Pick<LabDataset, "symbol" | "interval" | "file">[]): string[] {
  const n = new Map<string, number>();
  for (const d of sets) if (!d.file && d.symbol) n.set(d.interval, (n.get(d.interval) ?? 0) + 1);
  return [...n].filter(([, c]) => c > 1).map(([tf]) => tf).sort((a, b) => (INTERVAL_MINUTES[a as Interval] ?? 0) - (INTERVAL_MINUTES[b as Interval] ?? 0));
}

/** When the curves of a run are read: daily if they fit, "big" = too many backtests to keep, null = nothing to add up */
export function potGrid(window: LabWindow | null, sets: LabDataset[], strategies: number): TimeGrid | "big" | null {
  const tfs = potTfs(sets);
  if (!window || !tfs.length) return null;
  const used = sets.filter((d) => tfs.includes(d.interval));
  const perPoint = used.reduce((n, d) => n + strategies * (d.pairs.length + 1) + 1, 0);
  const days = Math.max(1, (window.end - window.start) / DAY);
  const step = Math.max(1, Math.ceil((perPoint * days) / MAX_POINTS));
  if (step > MAX_STEP_DAYS) return "big";
  return { start: window.start, step: step * DAY, n: Math.ceil(days / step) };
}

export function holdCurve(klines: KlineData[], tfMs: number, grid: TimeGrid): Float32Array {
  const first = +klines[0].open;
  return onGrid(klines.map((k) => k.openTime), klines.map((k) => (+k.close / first - 1) * 100), tfMs, grid);
}

export interface PotLine {
  /** Pot value over time, % (starts from 0, one point per grid time) */
  curve: number[];
  ret: number;
  /** Deepest fall from a high, measured at the grid times */
  dd: number;
}

const line = (curves: Float32Array[]): PotLine => {
  const n = curves[0].length;
  const curve = new Array<number>(n + 1).fill(0);
  let peak = 1;
  let dd = 0;
  for (let k = 0; k < n; k++) {
    let sum = 0;
    for (const c of curves) sum += c[k];
    const v = sum / curves.length;
    curve[k + 1] = v;
    const eq = 1 + v / 100;
    if (eq > peak) peak = eq;
    dd = Math.max(dd, ((peak - eq) / peak) * 100);
  }
  return { curve, ret: curve[n], dd };
};

export interface PotStat extends PotLine {
  key: string;
  s: string;
  f: string | null;
  /** What each coin's share made, best first */
  coins: { symbol: string; ret: number; dd: number }[];
  profitable: number;
  /** Average worst fall of the coins traded alone — what splitting the money saves */
  aloneDd: number;
}

export interface PotResult {
  stats: PotStat[];
  /** The same split, bought on the first day and held */
  hold: PotLine;
  coins: number;
}

/** Add up the coins of one timeframe, best pot first */
export function sumPots(sets: { symbol: string; pot: PotCurves }[]): PotResult | null {
  if (sets.length < 2) return null;
  const keys = [...new Set(sets.flatMap((x) => Object.keys(x.pot.curves)))];
  const stats: PotStat[] = [];
  for (const key of keys) {
    const has = sets.filter((x) => x.pot.curves[key]);
    if (has.length < 2) continue;
    const total = line(has.map((x) => x.pot.curves[key]));
    const coins = has.map((x) => { const l = line([x.pot.curves[key]]); return { symbol: x.symbol, ret: l.ret, dd: l.dd }; }).sort((a, b) => b.ret - a.ret);
    stats.push({
      key, ...readPotKey(key), ...total, coins,
      profitable: coins.filter((c) => c.ret > 0).length,
      aloneDd: coins.reduce((n, c) => n + c.dd, 0) / coins.length,
    });
  }
  if (!stats.length) return null;
  return { stats: stats.sort((a, b) => b.ret - a.ret), hold: line(sets.map((x) => x.pot.hold)), coins: sets.length };
}
