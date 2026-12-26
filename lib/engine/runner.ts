import { lookAhead, type AheadInput } from "./ahead";
import { onGrid, runBacktest, runExposure, splitStats, toSummary, tradeEnds } from "./backtest";
import { normalizeHtf } from "./htf";
import { fillNotes } from "./notes";
import { ComputeCache, engineOf, getIndicator, normalizeParams, planRun } from "./registry";
import type { BacktestConfig, BacktestResult, BacktestSummary, FillMode, Params, TimeGrid } from "./types";

export interface RunJob {
  indicatorId: string;
  params?: Partial<Params>;
  config: BacktestConfig;
  /** true → full result (trades + equity); false → light summary for ranking */
  full: boolean;
  /** Evaluate only the last N bars (warm-up comes from the bars before). Omit = whole dataset. */
  evalBars?: number;
  /** Summaries only: also report the bars before this index and the bars from it on separately (`parts`) */
  splitAt?: number;
  /** Summaries only: also return the equity curve at these times (`onGrid`) */
  grid?: TimeGrid;
  /** Summaries only: also return the best and the worst trade */
  ends?: boolean;
  /** Summaries only: also work out where and when the strategy acts next (`lookAhead`) */
  ahead?: AheadInput;
  /** With `full`: only the trades matter — no texts, and the rules are followed past the loss of the pretend account */
  probe?: boolean;
}

export type JobOutput = BacktestResult | BacktestSummary;

/** Shared by the Web Worker and the main-thread fallback */
export function runJob(cache: ComputeCache, job: RunJob): JobOutput {
  const def = getIndicator(job.indicatorId);
  if (!def) throw new Error(`Unknown indicator: ${job.indicatorId}`);
  const params = normalizeParams(def, job.params);
  const invalid = def.validate?.(params);
  if (invalid) throw new Error(invalid);

  const bars = cache.dataBars;
  const { ctx, warmup } = planRun(def, params, bars, job.evalBars);
  if (bars.length - ctx.startIndex < 30) {
    throw new Error(`ข้อมูลไม่พอ: ต้องอุ่นเครื่อง ${warmup.toLocaleString()} แท่ง + ประเมินอย่างน้อย 30 แท่ง (มี ${bars.length.toLocaleString()})`);
  }

  const trend = cache.htfTrend(job.config.htf, ctx.tfMinutes);
  const filter = {
    ...(trend ? { regime: trend.regime, htf: normalizeHtf(job.config.htf) } : {}),
    btc: job.config.btcFilter ? cache.btcGate(ctx.tfMinutes) : null,
  };
  const afterRuin = job.probe ? "continue" as const : undefined;
  const r = cache.compute(def, params, ctx);
  // Only the full result shows them
  const reasons = job.full && !job.probe ? def.reasons?.(r, params) ?? null : null;
  const engine = engineOf(def, params);
  let result: BacktestResult;
  if (engine.kind === "exposure") {
    if (!def.exposure) throw new Error(`${def.id}: exposure() missing`);
    result = runExposure(bars, def.exposure(r, bars, params), job.config, engine.direction, {
      startIndex: ctx.startIndex, reasons, warmupBars: warmup, fill: engine.fill ?? "nextOpen", afterRuin, ...filter,
    });
  } else {
    const fill: FillMode = job.config.fill === "auto" ? def.defaultFill ?? "close" : job.config.fill;
    result = runBacktest(bars, def.signals(r, bars, params), job.config, {
      startIndex: ctx.startIndex, fill, reasons, warmupBars: warmup, afterRuin, ...filter,
    });
  }
  if (job.probe) return result;
  if (job.full) return fillNotes(result, def);
  const summary = toSummary(result);
  if (job.splitAt !== undefined) summary.parts = splitStats(bars, result, job.splitAt);
  if (job.grid) summary.onGrid = onGrid(bars.time, result.equityCurve, ctx.tfMinutes * 60_000, job.grid);
  if (job.ends) summary.ends = tradeEnds(result.trades);
  if (job.ahead) summary.ahead = lookAhead(cache, job, job.ahead, (c, j) => runJob(c, j) as BacktestResult);
  return summary;
}
