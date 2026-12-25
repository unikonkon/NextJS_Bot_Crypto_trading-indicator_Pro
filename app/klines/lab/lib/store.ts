/**
 * Test-lab runs in the local database: one record per run (plan, settings, state of every dataset) and one
 * record of result rows per finished dataset — so a run can be continued later and old runs stay viewable.
 */
import type { BacktestConfig, BacktestSummary, Params, PartStats, TimeGrid } from "@/lib/engine/types";
import { dbGet, dbGetAll, dbPut, transact } from "@/lib/saved/db";
import type { LabDataset, LabPlan, LabShape, LabWindow } from "./plan";
import type { PotCurves } from "./pot";
import { MIN_TUNE_TRADES, type StopSet } from "./tune";

/**
 * One backtest of a run: strategy `s` with filter `f` ("id@tf", null = unfiltered) on one dataset —
 * and, in a run that looks for better settings, with parameter set `p` and Stop Loss / Take Profit set `x`.
 */
export interface LabRow {
  s: string;
  f: string | null;
  /** Index into the run's `variants[s]` (missing / 0 = the settings as they were) */
  p?: number;
  /** Index into the dataset's `stops` (missing / 0 = the trade settings as they were) */
  x?: number;
  /** The first part of the data (settings are chosen on it) and the rest (they are checked on it) — runs that look for settings only */
  a?: PartStats;
  b?: PartStats;
  /** Error message — the numbers below are then 0 */
  e?: string;
  ret: number;
  /** Trades */
  n: number;
  win: number;
  pf: number;
  dd: number;
  sharpe: number;
  /** Buy & hold over the same evaluated bars */
  hold: number;
  longRet: number;
  shortRet: number;
  longN: number;
  shortN: number;
  /** Share (0–1) of the evaluated bars where the filter had no direction — filtered rows only */
  u?: number;
  /** Short equity curve, % — kept for the unfiltered run and the best setup of each strategy (see `keepSparks`) */
  sp?: number[];
}

const SPARK_POINTS = 24;

function shortSpark(v: number[]): number[] | undefined {
  if (v.length < 2) return undefined;
  const out: number[] = [];
  for (let i = 0; i < SPARK_POINTS; i++) out.push(Math.round(v[Math.round((i * (v.length - 1)) / (SPARK_POINTS - 1))] * 10) / 10);
  return out;
}

const round2 = (v: number) => Math.round(v * 100) / 100;
const part = (x: PartStats): PartStats => ({ ret: round2(x.ret), n: x.n, win: round2(x.win), dd: round2(x.dd), hold: round2(x.hold) });

export function toRow(s: string, f: string | null, out: BacktestSummary | Error, p = 0, x = 0): LabRow {
  const setup = { ...(p ? { p } : {}), ...(x ? { x } : {}) };
  if (out instanceof Error) return { s, f, ...setup, e: out.message, ret: 0, n: 0, win: 0, pf: 0, dd: 0, sharpe: 0, hold: 0, longRet: 0, shortRet: 0, longN: 0, shortN: 0 };
  const h = out.htf;
  const known = h ? h.bullBars + h.bearBars + h.unknownBars : 0;
  return {
    ...(f && h && known > 0 && h.unknownBars > 0 ? { u: Math.round((h.unknownBars / known) * 1000) / 1000 } : {}),
    ...(out.spark?.length ? { sp: shortSpark(out.spark) } : {}),
    ...(out.parts ? { a: part(out.parts.a), b: part(out.parts.b) } : {}),
    ...setup,
    s, f, ret: out.totalReturnPct, n: out.totalTrades, win: out.winRate, pf: out.profitFactor, dd: out.maxDrawdownPct, sharpe: out.sharpeRatio,
    hold: out.buyAndHoldPct, longRet: out.long.returnPct, shortRet: out.short.returnPct, longN: out.long.trades, shortN: out.short.trades,
  };
}

/** The run as it was set: no filter, the settings and the stops untouched */
export const isBase = (r: Pick<LabRow, "f" | "p" | "x">) => !r.f && !r.p && !r.x;

/**
 * What the "best setup" of a strategy is chosen by. A run that looks for settings chooses on the first part of
 * the data only, so the rest stays an honest check — and a setup that hardly traded there is not a candidate.
 */
export function scoreOf(r: LabRow): number {
  if (!r.a) return r.ret;
  return r.a.n >= MIN_TUNE_TRADES ? r.a.ret : Math.min(r.a.ret, 0) - 1e6;
}

/**
 * A run with trend filters or many settings has dozens of rows per strategy on every dataset — the sparkline is
 * kept only for the rows the lists show first: the run as it was set and the best setup of each strategy.
 */
export function keepSparks(rows: LabRow[]): LabRow[] {
  const best = new Map<string, LabRow>();
  for (const r of rows) {
    if (r.e) continue;
    const cur = best.get(r.s);
    if (!cur || scoreOf(r) > scoreOf(cur)) best.set(r.s, r);
  }
  return rows.map((r) => {
    if (!r.sp || isBase(r) || best.get(r.s) === r) return r;
    const { sp: _sp, ...rest } = r;
    void _sp;
    return rest;
  });
}

export interface LabDatasetState extends LabDataset {
  status: "pending" | "done" | "error";
  error?: string;
  /** Known once loaded */
  loaded?: { bars: number; from: number; to: number; firstPrice: number; lastPrice: number };
  /** Stop Loss / Take Profit sets tried on this dataset — rows point into it with `x` */
  stops?: StopSet[];
  /** Where the data is cut: settings are chosen on the bars before `time`, checked on the bars from it on */
  split?: { index: number; time: number };
}

export interface LabRun {
  id: string;
  createdAt: number;
  updatedAt: number;
  plan: LabPlan;
  /** Period resolved when the run started (null = CSV files) */
  window: LabWindow | null;
  /** Indicator ids tested, and the settings every one of them (and the filters) ran with */
  strategies: string[];
  params: Record<string, Params>;
  /** Parameter sets tried per strategy ([0] = its settings in `params`) — rows point into it with `p` */
  variants?: Record<string, Params[]>;
  /** Setups per strategy, aligned with `strategies` (missing = one each) */
  shape?: LabShape[];
  /** Share (0–1) of every dataset the settings are chosen on (missing = the run does not look for settings) */
  split?: number;
  /** Trade settings of every backtest (its own trend filter is off — filters come from the datasets' pairs) */
  config: BacktestConfig;
  datasets: LabDatasetState[];
  /** Several coins as one pot of money: when their curves were read ("big" = too many backtests to keep them) */
  pot?: TimeGrid | "big";
  /** "running" in the database with no runner alive = the page was closed mid-run (continue it) */
  status: "running" | "stopped" | "done";
  runs: number;
}

export const newRunId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

function valid(r: unknown): r is LabRun {
  const x = r as LabRun | null;
  return !!x && typeof x.id === "string" && Array.isArray(x.datasets) && Array.isArray(x.strategies) && !!x.plan;
}

/** Newest first */
export async function listRuns(): Promise<LabRun[]> {
  return (await dbGetAll<LabRun>("labRuns")).filter(valid).sort((a, b) => b.createdAt - a.createdAt);
}

export async function getRun(id: string): Promise<LabRun | null> {
  const r = await dbGet<LabRun>("labRuns", id);
  return valid(r) ? r : null;
}

export const putRun = (run: LabRun) => dbPut("labRuns", run);

const rowsOf = (runId: string) => IDBKeyRange.bound([runId, ""], [runId, "￿"]);

/** The curves of a run are kept beside its rows, under their own id, so listing the rows never reads them */
const potId = (runId: string) => `${runId}~pot`;
export const putPot = (runId: string, key: string, pot: PotCurves) => dbPut("labRows", { runId: potId(runId), key, pot });
export const getPot = async (runId: string, key: string) => (await dbGet<{ pot: PotCurves }>("labRows", [potId(runId), key]))?.pot ?? null;

export async function deleteRun(id: string): Promise<void> {
  await transact(["labRuns", "labRows"], "readwrite", (s) => { s("labRuns").delete(id); s("labRows").delete(rowsOf(id)); s("labRows").delete(rowsOf(potId(id))); });
}

export const putRows = (runId: string, key: string, rows: LabRow[]) => dbPut("labRows", { runId, key, rows });

/** Rows stored before the engine stopped at zero: a fall of 100% or more means the money was gone, whatever the return says */
function fixRow(r: LabRow): LabRow {
  if (!(r.dd >= 100) || r.ret <= -99.995) return r;
  const lost = (x: PartStats): PartStats => (x.dd >= 100 ? { ...x, ret: -100, dd: 100 } : x);
  const inA = !!r.a && r.a.dd >= 100;
  const { sp: _sp, ...rest } = r;
  void _sp;
  return {
    ...rest, ret: -100, dd: 100,
    ...(r.a ? { a: lost(r.a) } : {}),
    ...(r.b ? { b: inA ? { ...r.b, ret: 0, n: 0, win: 0, dd: 0 } : lost(r.b) } : {}),
  };
}

/** Dataset key → its rows */
export async function getRows(runId: string): Promise<Map<string, LabRow[]>> {
  const all = await dbGetAll<{ key: string; rows: LabRow[] }>("labRows", rowsOf(runId));
  return new Map(all.map((r) => [r.key, r.rows.map(fixRow)]));
}

export async function getDatasetRows(runId: string, key: string): Promise<LabRow[] | null> {
  return (await dbGet<{ rows: LabRow[] }>("labRows", [runId, key]))?.rows.map(fixRow) ?? null;
}
