/**
 * Test-lab runs in the local database: one record per run (plan, settings, state of every dataset) and one
 * record of result rows per finished dataset — so a run can be continued later and old runs stay viewable.
 */
import type { BacktestConfig, BacktestSummary, Params } from "@/lib/engine/types";
import { dbGet, dbGetAll, dbPut, transact } from "@/lib/saved/db";
import type { LabDataset, LabPlan, LabWindow } from "./plan";

/** One backtest of a run: strategy `s` with filter `f` ("id@tf", null = unfiltered) on one dataset */
export interface LabRow {
  s: string;
  f: string | null;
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
}

export function toRow(s: string, f: string | null, out: BacktestSummary | Error): LabRow {
  if (out instanceof Error) return { s, f, e: out.message, ret: 0, n: 0, win: 0, pf: 0, dd: 0, sharpe: 0, hold: 0, longRet: 0, shortRet: 0, longN: 0, shortN: 0 };
  return {
    s, f, ret: out.totalReturnPct, n: out.totalTrades, win: out.winRate, pf: out.profitFactor, dd: out.maxDrawdownPct, sharpe: out.sharpeRatio,
    hold: out.buyAndHoldPct, longRet: out.long.returnPct, shortRet: out.short.returnPct, longN: out.long.trades, shortN: out.short.trades,
  };
}

export interface LabDatasetState extends LabDataset {
  status: "pending" | "done" | "error";
  error?: string;
  /** Known once loaded */
  loaded?: { bars: number; from: number; to: number; firstPrice: number; lastPrice: number };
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
  /** Trade settings of every backtest (its own trend filter is off — filters come from the datasets' pairs) */
  config: BacktestConfig;
  datasets: LabDatasetState[];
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

export async function deleteRun(id: string): Promise<void> {
  await transact(["labRuns", "labRows"], "readwrite", (s) => { s("labRuns").delete(id); s("labRows").delete(rowsOf(id)); });
}

export const putRows = (runId: string, key: string, rows: LabRow[]) => dbPut("labRows", { runId, key, rows });

/** Dataset key → its rows */
export async function getRows(runId: string): Promise<Map<string, LabRow[]>> {
  const all = await dbGetAll<{ key: string; rows: LabRow[] }>("labRows", rowsOf(runId));
  return new Map(all.map((r) => [r.key, r.rows]));
}

export async function getDatasetRows(runId: string, key: string): Promise<LabRow[] | null> {
  return (await dbGet<{ rows: LabRow[] }>("labRows", [runId, key]))?.rows ?? null;
}
