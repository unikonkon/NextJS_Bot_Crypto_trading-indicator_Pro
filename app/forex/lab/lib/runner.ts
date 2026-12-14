"use client";

/**
 * Runs a plan of the Forex test lab: one dataset after another (candles from this device, the missing ones
 * fetched first unless the plan says not to → every strategy × filter on the worker pool → store the rows),
 * saving the run after each dataset so it can be stopped, continued later and viewed again.
 * Lives outside React: the run keeps going while the user moves between pages of the app.
 *
 * The crypto lab's runner (app/klines/lab/lib/runner) does the same on Binance bars; this one differs in where
 * the candles come from, in the trend filters being built from 1h candles, and in the trading cost, which is a
 * spread in pips per pair and so a different fee on every dataset.
 */
import type { KlineData } from "@/lib/types/kline";
import { normalizeHtf } from "@/lib/engine/htf";
import { getIndicator, normalizeParams } from "@/lib/engine/registry";
import type { RunJob } from "@/lib/engine/runner";
import type { BacktestConfig, BacktestSummary, HtfInterval, Params } from "@/lib/engine/types";
import { AbortedError, BacktestPool } from "@/lib/engine/worker/pool";
import { FX_BASE, aggregateRows, fxKlines, type FxRow, type FxTf } from "@/lib/forex/bars";
import { pipsToFeePct, refPriceOf } from "@/lib/forex/costs";
import { fxPair } from "@/lib/forex/pairs";
import type { FxDayUsage } from "@/lib/forex/usage";
import { recordSpeed, runsOf, shapeOf, workOf, type LabShape } from "@/app/klines/lab/lib/plan";
import { keepSparks, newRunId, toRow, type LabRow } from "@/app/klines/lab/lib/store";
import { stopSets, tunePlan, TUNE_SPLIT, typicalRangePct } from "@/app/klines/lab/lib/tune";
import { FxError, loadFxRows, type FxLoadMode } from "../../lib/client";
import { fxDatasetsOf, fxSetLabel, fxSetNeeds, fxStrategyIds, resolveFxWindow, type FxLabPlan } from "./plan";
import { getFxRun, putFxRows, putFxRun, type FxLabDatasetState, type FxLabRun } from "./store";

/** Most backtests of one dataset (their rows are kept in memory together when the results are shown) */
export const FX_LAB_MAX_SET_RUNS = 60_000;
/** Candles held by all workers together — fewer workers run a very long dataset */
const WORKER_BAR_BUDGET = 1_200_000;

export interface FxLabProgress {
  /** Index of the dataset in run.datasets */
  index: number;
  stage: "load" | "filter" | "run";
  /** Candles on the device so far (stage "load") */
  loaded: number;
  /** The provider's allowance of this minute is used up — the load continues by itself */
  waiting: boolean;
  /** Backtests finished / planned of this dataset (stage "run") */
  done: number;
  total: number;
}

export interface FxLabState {
  /** The run being executed (its dataset states are live) — null when idle */
  run: FxLabRun | null;
  progress: FxLabProgress | null;
  /** Dataset keys whose rows were stored since the run started — pages reload those */
  finished: string[];
  error: string | null;
  /** Today's count of spent credits, as the last request reported it */
  usage: FxDayUsage | null;
  /** Requests (credits) this run has made */
  credits: number;
}

const IDLE: FxLabState = { run: null, progress: null, finished: [], error: null, usage: null, credits: 0 };
let state: FxLabState = IDLE;
const listeners = new Set<() => void>();
let ctrl: AbortController | null = null;
let lastEmit = 0;

function emit(patch: Partial<FxLabState>) {
  state = { ...state, ...patch };
  lastEmit = performance.now();
  listeners.forEach((fn) => fn());
}

export function subscribeFxLab(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export const getFxLabState = () => state;
export const getFxLabServerState = () => IDLE;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const warnLeave = (e: BeforeUnloadEvent) => { e.preventDefault(); };

/** Setups per strategy of a run */
export const fxShapeOfRun = (run: FxLabRun): LabShape[] => run.shape ?? run.strategies.map(() => ({ p: 1, x: 1 }));

interface LabJob {
  job: RunJob;
  s: string;
  f: string | null;
  p: number;
  x: number;
}

/**
 * Every backtest of one dataset: strategy × parameter set × Stop Loss / Take Profit set × (unfiltered + each filter).
 * Ordered so the backtests sharing a parameter set follow each other — the workers compute the indicator once for them.
 */
function jobsOf(run: FxLabRun, ds: FxLabDatasetState, traded: BacktestConfig, splitAt: number | undefined): LabJob[] {
  const out: LabJob[] = [];
  const shape = fxShapeOfRun(run);
  run.strategies.forEach((s, k) => {
    const sets = run.variants?.[s] ?? [run.params[s]];
    const stops = shape[k].x > 1 && ds.stops ? ds.stops : [null];
    sets.forEach((params, p) => {
      stops.forEach((stop, x) => {
        const config = stop && x > 0 ? { ...traded, stopLoss: stop.sl, takeProfit: stop.tp } : traded;
        const base: RunJob = { indicatorId: s, params, config, full: false, ...(splitAt ? { splitAt } : {}) };
        out.push({ job: base, s, f: null, p, x });
        for (const f of ds.pairs) {
          const [id, tf] = f.split("@");
          out.push({ job: { ...base, config: { ...config, htf: { enabled: true, interval: tf as HtfInterval, indicator: id, params: { [id]: run.params[id] ?? {} } } } }, s, f, p, x });
        }
      });
    });
  });
  return out;
}

/** The trade settings of one dataset: the run's, with this pair's spread as the fee */
export const fxTraded = (run: FxLabRun, ds: FxLabDatasetState): BacktestConfig => ({ ...run.config, feesPct: ds.fee ?? 0, slippagePct: 0 });

async function execute(first: FxLabRun, key: string, c: AbortController) {
  let run: FxLabRun = { ...first, status: "running", updatedAt: Date.now() };
  const save = (patch: Partial<FxLabRun>) => {
    run = { ...run, ...patch, updatedAt: Date.now() };
    return putFxRun(run).catch((err) => emit({ error: `บันทึกความคืบหน้าไม่สำเร็จ: ${message(err)}` }));
  };
  const setDataset = (i: number, patch: Partial<FxLabDatasetState>) => run.datasets.map((d, k) => (k === i ? { ...d, ...patch } : d));
  emit({ run, progress: null, finished: [], error: null, credits: 0 });
  window.addEventListener("beforeunload", warnLeave);
  await save({});

  const mode: FxLoadMode = run.plan.offline ? "cache" : "fill";
  const toNow = run.window?.toNow ?? false;
  const cores = navigator.hardwareConcurrency || 4;
  const maxWorkers = Math.max(1, Math.min(8, cores - 1));
  let pool: BacktestPool | null = null;
  let credits = 0;
  try {
    for (let i = 0; i < run.datasets.length && !c.signal.aborted; i++) {
      let ds = run.datasets[i];
      if (ds.status !== "pending") continue;
      const shape = fxShapeOfRun(run);
      const total = runsOf(shape, ds.pairs.length);
      const at = (p: Partial<FxLabProgress>, force = true) => {
        if (!force && performance.now() - lastEmit < 150) return;
        emit({ progress: { index: i, stage: "load", loaded: 0, waiting: false, done: 0, total, ...p } });
      };
      try {
        at({});
        const pair = fxPair(ds.symbol);
        if (!pair) throw new Error("ไม่รู้จักคู่เงินนี้");
        const tf = ds.interval as FxTf;

        // Candles: this dataset's own, and the 1h ones its filters are built from (often the same block)
        const blocks = new Map<string, FxRow[]>();
        for (const need of fxSetNeeds(ds, toNow && !run.plan.offline, run.params)) {
          const got = await loadFxRows(key, pair.id, need, mode, c.signal, (p) => at({ loaded: p.bars, waiting: p.waiting }, false));
          blocks.set(need.tf, got.rows);
          if (got.credits) {
            credits += got.credits;
            emit({ credits, ...(got.usage ? { usage: got.usage } : {}) });
          }
          if (c.signal.aborted) break;
        }
        if (c.signal.aborted) break;
        const { start, end } = ds;
        const baseRows = (blocks.get(FX_BASE[tf].tf) ?? []).filter((r) => r[0] >= start && r[0] <= end);
        const klines = fxKlines(baseRows, tf);
        if (klines.length < 50) {
          throw new Error(run.plan.offline ? `ในเครื่องมีข้อมูลไม่พอ (${klines.length} แท่ง) — ปิด “ใช้เฉพาะข้อมูลในเครื่อง” เพื่อดึงเพิ่ม` : `ข้อมูลไม่พอ (${klines.length} แท่ง)`);
        }

        at({ stage: "filter", loaded: klines.length });
        const sets: Partial<Record<HtfInterval, KlineData[]>> = {};
        const hours = (blocks.get("1h") ?? []).filter((r) => r[0] <= end);
        for (const f of ds.pairs) {
          const t = f.split("@")[1] as HtfInterval;
          if (!sets[t] && hours.length) sets[t] = aggregateRows(hours, t as FxTf, { stretch: true });
        }

        // The cost of this pair: its spread turned into the engine's fee at the middle price of these candles
        const spread = run.spreads[pair.id] ?? pair.spread;
        const fee = pipsToFeePct(spread, pair, refPriceOf(klines.map((k) => +k.close)));
        // Looking for settings: they are chosen on the first part of the data and checked on the rest
        const splitAt = run.split ? Math.floor(klines.length * run.split) : undefined;
        const tried = run.plan.stopsOn && shape.some((x) => x.x > 1)
          ? stopSets(run.plan.stopKinds, run.plan.stopDepth, run.config, typicalRangePct(klines))
          : undefined;
        ds = { ...ds, spread, fee, stops: tried, split: splitAt ? { index: splitAt, time: klines[splitAt].openTime } : undefined };
        const jobs = jobsOf(run, ds, fxTraded(run, ds), splitAt);

        const want = Math.max(1, Math.min(maxWorkers, Math.floor(WORKER_BAR_BUDGET / klines.length)));
        if (pool && pool.size !== want) { pool.terminate(); pool = null; }
        pool ??= new BacktestPool(want);
        pool.setData(klines);
        pool.setHtf(sets);
        at({ stage: "run", loaded: klines.length });
        const t1 = performance.now();
        const outs = await pool.runMany(jobs.map((j) => j.job), (done) => at({ stage: "run", loaded: klines.length, done }, false), c.signal);
        recordSpeed("work", workOf(klines.length, shape, ds.pairs.length), (performance.now() - t1) / 1000);

        const rows: LabRow[] = keepSparks(outs.map((o, k) => toRow(jobs[k].s, jobs[k].f, o as BacktestSummary | Error, jobs[k].p, jobs[k].x)));
        await putFxRows(run.id, ds.key, rows);
        const last = klines[klines.length - 1];
        await save({
          datasets: setDataset(i, {
            status: "done", error: undefined, bars: klines.length, spread, fee, stops: ds.stops, split: ds.split,
            // The period that was really tested: what the viewer and a saved entry load again
            start: klines[0].openTime, end: Math.max(last.openTime, Math.min(ds.end, last.closeTime)),
            loaded: { bars: klines.length, from: klines[0].openTime, to: last.openTime, firstPrice: +klines[0].open, lastPrice: +last.close },
          }),
        });
        emit({ run, finished: [...state.finished, ds.key] });
      } catch (err) {
        if (c.signal.aborted || err instanceof AbortedError) break;
        // Out of credits for the day, or the password was refused: every other dataset would fail the same way
        if (err instanceof FxError && (err.limit === "day" || err.status === 401)) {
          emit({ error: `หยุดที่ ${fxSetLabel(ds)}: ${err.message} — ชุดที่เหลือรันต่อได้ภายหลัง` });
          break;
        }
        // One dataset failing must not stop the others
        await save({ datasets: setDataset(i, { status: "error", error: message(err) }) });
        emit({ run });
      }
    }
  } finally {
    pool?.terminate();
    window.removeEventListener("beforeunload", warnLeave);
    await save({ status: run.datasets.some((d) => d.status === "pending") ? "stopped" : "done" });
    ctrl = null;
    emit({ run, progress: null });
  }
}

export interface FxLabContext {
  /** The alerts password — every fetch of candles needs it */
  key: string;
  favorites: string[];
  /** Settings per indicator id (the Forex chart page's, with the plan's override on top) */
  params: Record<string, Params>;
  config: BacktestConfig;
  /** Round-trip cost in pips per pair id (pairs left out use their default) */
  spreads: Record<string, number>;
}

/** Start a new run of `plan`; resolves with its id once it is stored (the run itself continues in the background) */
export async function startFxLabRun(plan: FxLabPlan, ctx: FxLabContext): Promise<string> {
  if (ctrl) throw new Error("มีการรันอยู่แล้ว — หยุดรอบนั้นก่อน");
  const now = Date.now();
  const window = resolveFxWindow(plan, now);
  const strategies = fxStrategyIds(plan, ctx.favorites);
  const datasets: FxLabDatasetState[] = fxDatasetsOf(plan, window, ctx.params).map((d) => ({ ...d, status: "pending" }));
  if (!strategies.length || !datasets.length) throw new Error("แผนยังไม่ครบ — เลือกข้อมูลและกลยุทธ์ก่อน");
  // Only the settings this run uses, as they are now: continuing later must not pick up newer ones
  const used = new Set([...strategies, ...datasets.flatMap((d) => d.pairs.map((f) => f.split("@")[0]))]);
  const params: Record<string, Params> = {};
  for (const id of used) if (ctx.params[id]) params[id] = { ...ctx.params[id] };
  // The fee is set per dataset from the pair's spread; the filter comes from the datasets' pairs
  const config: BacktestConfig = { ...ctx.config, feesPct: 0, slippagePct: 0, htf: { ...normalizeHtf(ctx.config.htf), enabled: false } };
  const spreads: Record<string, number> = {};
  for (const d of datasets) spreads[d.symbol] = ctx.spreads[d.symbol] ?? fxPair(d.symbol)?.spread ?? 0;
  // The sets are fixed here, with the run: continuing it later must try exactly the same ones
  const shape = shapeOf(plan, strategies, ctx.params, config);
  const tuning = shape.some((x) => x.p > 1 || x.x > 1);
  let variants: Record<string, Params[]> | undefined;
  if (plan.tuneOn) {
    variants = {};
    for (const id of strategies) {
      const def = getIndicator(id);
      if (def) variants[id] = tunePlan(def, normalizeParams(def, ctx.params[id]), plan.tuneDepth).variants;
    }
  }
  const largest = datasets.reduce((n, d) => Math.max(n, runsOf(shape, d.pairs.length)), 0);
  if (largest > FX_LAB_MAX_SET_RUNS) {
    throw new Error(`ชุดข้อมูลหนึ่งมี ${largest.toLocaleString()} รอบ เกิน ${FX_LAB_MAX_SET_RUNS.toLocaleString()} — ลดจำนวนกลยุทธ์ ระดับความละเอียด หรือตัวกรอง`);
  }
  const run: FxLabRun = {
    id: newRunId(), createdAt: now, updatedAt: now, plan, window, strategies, params, config, spreads,
    ...(tuning ? { shape, split: TUNE_SPLIT } : {}),
    ...(variants ? { variants } : {}),
    datasets, status: "running",
    runs: datasets.reduce((n, d) => n + runsOf(shape, d.pairs.length), 0),
  };
  const c = new AbortController();
  ctrl = c; // taken before the first await: a second click must not start another run
  try {
    await putFxRun(run);
  } catch (err) {
    ctrl = null;
    throw err;
  }
  void execute(run, ctx.key, c);
  return run.id;
}

/** Continue a stopped run: the datasets that have not run yet, and the ones that failed */
export async function resumeFxLabRun(id: string, key: string): Promise<void> {
  if (ctrl) throw new Error("มีการรันอยู่แล้ว — หยุดรอบนั้นก่อน");
  const c = new AbortController();
  ctrl = c;
  const run = await getFxRun(id).catch(() => null);
  if (!run) { ctrl = null; throw new Error("ไม่พบรอบนี้ในเครื่องแล้ว"); }
  void execute({ ...run, datasets: run.datasets.map((d) => (d.status === "error" ? { ...d, status: "pending", error: undefined } : d)) }, key, c);
}

export function stopFxLabRun() {
  ctrl?.abort();
}

/** Drop a finished / stopped run from the runner's memory (it was deleted) */
export function forgetFxLabRun(id: string) {
  if (!ctrl && state.run?.id === id) emit({ run: null, progress: null, finished: [], error: null });
}
