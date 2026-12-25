"use client";

/**
 * Runs a test-lab plan: one dataset after another (download → run every strategy × filter on the worker pool →
 * store the rows), saving the run after each dataset so it can be stopped, continued later and viewed again.
 * Lives outside React: the run keeps going while the user moves between pages of the app.
 */
import type { CsvFileInfo } from "@/app/api/dataShowUI/route";
import type { Interval, KlineData } from "@/lib/types/kline";
import { normalizeHtf } from "@/lib/engine/htf";
import { getIndicator, htfWarmupBars, normalizeParams } from "@/lib/engine/registry";
import type { RunJob } from "@/lib/engine/runner";
import { HTF_MINUTES, type BacktestConfig, type BacktestSummary, type ExtraSets, type HtfInterval, type Params, type TimeGrid } from "@/lib/engine/types";
import { AbortedError, BacktestPool } from "@/lib/engine/worker/pool";
import { loadBtcBars } from "../../lib/backtest-load";
import { loadCsvFile, loadHtfBars } from "../../lib/batch";
import { fetchKlinesRange, normalizeKlines } from "../../lib/kline-fetch";
import { isKeepEnabled, loadRangeStored } from "../../lib/kline-store";
import { datasetsOf, LAB_MAX_SET_RUNS, recordSpeed, resolveWindow, runsOf, shapeOf, strategyIds, usesStore, workOf, type LabPlan, type LabShape } from "./plan";
import { holdCurve, potGrid, potKey, potTfs, type PotCurves } from "./pot";
import { getRun, keepSparks, newRunId, putPot, putRows, putRun, toRow, type LabDatasetState, type LabRow, type LabRun } from "./store";
import { stopSets, tunePlan, TUNE_SPLIT, typicalRangePct } from "./tune";

/** 2017-01-01 UTC — Binance has no klines before 2017 */
const EXCHANGE_START = Date.UTC(2017, 0, 1);
const DAY = 86_400_000;
/** Bars held by all workers together — fewer workers run a very long dataset */
const WORKER_BAR_BUDGET = 1_200_000;

export interface LabProgress {
  /** Index of the dataset in run.datasets */
  index: number;
  stage: "load" | "filter" | "run";
  /** Bars loaded so far (stage "load") */
  loaded: number;
  /** Backtests finished / planned of this dataset (stage "run") */
  done: number;
  total: number;
}

export interface LabState {
  /** The run being executed (its dataset states are live) — null when idle */
  run: LabRun | null;
  progress: LabProgress | null;
  /** Dataset keys whose rows were stored since the run started — pages reload those */
  finished: string[];
  error: string | null;
}

const IDLE: LabState = { run: null, progress: null, finished: [], error: null };
let state: LabState = IDLE;
const listeners = new Set<() => void>();
let ctrl: AbortController | null = null;
let lastEmit = 0;

function emit(patch: Partial<LabState>) {
  state = { ...state, ...patch };
  lastEmit = performance.now();
  listeners.forEach((fn) => fn());
}

export function subscribeLab(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export const getLabState = () => state;
export const getLabServerState = () => IDLE;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const warnLeave = (e: BeforeUnloadEvent) => { e.preventDefault(); };

async function loadBars(ds: LabDatasetState, signal: AbortSignal, onLoaded: (n: number) => void): Promise<{ klines: KlineData[]; fetched: number }> {
  if (ds.file) return { klines: await loadCsvFile(ds.file, signal), fetched: 0 };
  const interval = ds.interval as Interval;
  if (usesStore(ds, isKeepEnabled())) {
    const { rows, use } = await loadRangeStored(ds.symbol, interval, ds.start, ds.end, signal, onLoaded);
    // Stored bars that could not be updated would silently test a shorter period
    if (use.stale) throw new Error(`โหลดข้อมูลไม่ครบ: ${use.stale}`);
    return { klines: rows, fetched: use.fetched };
  }
  const rows = normalizeKlines(await fetchKlinesRange(ds.symbol, interval, ds.start, ds.end, signal, onLoaded));
  return { klines: rows, fetched: rows.length };
}

/** Setups per strategy of a run (one each in runs made before the lab could look for settings) */
export const shapeOfRun = (run: LabRun): LabShape[] => run.shape ?? run.strategies.map(() => ({ p: 1, x: 1 }));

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
function jobsOf(run: LabRun, ds: LabDatasetState, splitAt: number | undefined, grid: TimeGrid | undefined): LabJob[] {
  const out: LabJob[] = [];
  const shape = shapeOfRun(run);
  run.strategies.forEach((s, k) => {
    const sets = run.variants?.[s] ?? [run.params[s]];
    const stops = shape[k].x > 1 && ds.stops ? ds.stops : [null];
    sets.forEach((params, p) => {
      stops.forEach((stop, x) => {
        const config = stop && x > 0 ? { ...run.config, stopLoss: stop.sl, takeProfit: stop.tp } : run.config;
        const base: RunJob = { indicatorId: s, params, config, full: false, ...(splitAt ? { splitAt } : {}), ...(grid && !p && !x ? { grid } : {}) };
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

async function loadFilterBars(run: LabRun, ds: LabDatasetState, klines: KlineData[], tfMs: number) {
  const need = new Map<HtfInterval, number>();
  for (const f of ds.pairs) {
    const [id, tf] = f.split("@") as [string, HtfInterval];
    const warm = htfWarmupBars({ enabled: true, interval: tf, indicator: id, params: { [id]: run.params[id] ?? {} } });
    need.set(tf, Math.max(need.get(tf) ?? 0, warm));
  }
  const sets: ExtraSets<KlineData[]> = {};
  for (const [tf, warm] of need) {
    const from = Math.max(EXCHANGE_START, Math.floor((klines[0].openTime - warm * HTF_MINUTES[tf] * 60_000) / DAY) * DAY);
    sets[tf] = await loadHtfBars(ds.symbol, tf, from, klines[klines.length - 1].openTime + tfMs);
  }
  if (run.config.btcFilter) sets.btc = await loadBtcBars(klines[0].openTime, klines[klines.length - 1].openTime + tfMs);
  return sets;
}

async function execute(first: LabRun, c: AbortController) {
  let run: LabRun = { ...first, status: "running", updatedAt: Date.now() };
  const save = (patch: Partial<LabRun>) => {
    run = { ...run, ...patch, updatedAt: Date.now() };
    return putRun(run).catch((err) => emit({ error: `บันทึกความคืบหน้าไม่สำเร็จ: ${message(err)}` }));
  };
  const setDataset = (i: number, patch: Partial<LabDatasetState>) => run.datasets.map((d, k) => (k === i ? { ...d, ...patch } : d));
  emit({ run, progress: null, finished: [], error: null });
  window.addEventListener("beforeunload", warnLeave);
  await save({});

  const cores = navigator.hardwareConcurrency || 4;
  const maxWorkers = Math.max(1, Math.min(8, cores - 1));
  let pool: BacktestPool | null = null;
  try {
    for (let i = 0; i < run.datasets.length && !c.signal.aborted; i++) {
      let ds = run.datasets[i];
      if (ds.status !== "pending") continue;
      const shape = shapeOfRun(run);
      const total = runsOf(shape, ds.pairs.length);
      const at = (p: Partial<LabProgress>, force = true) => {
        if (!force && performance.now() - lastEmit < 150) return;
        emit({ progress: { index: i, stage: "load", loaded: 0, done: 0, total, ...p } });
      };
      try {
        at({});
        const t0 = performance.now();
        const { klines, fetched } = await loadBars(ds, c.signal, (n) => at({ loaded: n }, false));
        recordSpeed("load", fetched, (performance.now() - t0) / 1000);
        if (c.signal.aborted) break;
        if (klines.length < 50) throw new Error(`ข้อมูลไม่พอ (${klines.length} แท่ง)`);
        const tfMs = klines.length > 1 ? klines[1].openTime - klines[0].openTime : 60_000;
        // Looking for settings: they are chosen on the first part of the data and checked on the rest
        const splitAt = run.split ? Math.floor(klines.length * run.split) : undefined;
        const tried = run.plan.stopsOn && shape.some((x) => x.x > 1)
          ? stopSets(run.plan.stopKinds, run.plan.stopDepth, run.config, typicalRangePct(klines))
          : undefined;
        ds = { ...ds, stops: tried, split: splitAt ? { index: splitAt, time: klines[splitAt].openTime } : undefined };
        const grid = run.pot && run.pot !== "big" && potTfs(run.datasets).includes(ds.interval) ? run.pot : undefined;
        const jobs = jobsOf(run, ds, splitAt, grid);

        at({ stage: "filter", loaded: klines.length });
        const sets = await loadFilterBars(run, ds, klines, tfMs);
        if (c.signal.aborted) break;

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
        await putRows(run.id, ds.key, rows);
        if (grid) {
          const pot: PotCurves = { hold: holdCurve(klines, tfMs, grid), curves: {} };
          outs.forEach((o, k) => { if (!(o instanceof Error) && "onGrid" in o && o.onGrid) pot.curves[potKey(jobs[k].s, jobs[k].f)] = o.onGrid; });
          await putPot(run.id, ds.key, pot);
        }
        const last = klines[klines.length - 1];
        await save({
          datasets: setDataset(i, {
            status: "done", error: undefined, bars: klines.length, stops: ds.stops, split: ds.split,
            loaded: { bars: klines.length, from: klines[0].openTime, to: last.openTime, firstPrice: +klines[0].open, lastPrice: +last.close },
          }),
        });
        emit({ run, finished: [...state.finished, ds.key] });
      } catch (err) {
        if (c.signal.aborted || err instanceof AbortedError) break;
        // One dataset failing (a coin that is not listed, a network error) must not stop the others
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

export interface LabContext {
  favorites: string[];
  /** Settings per indicator id (the chart page's, with the plan's override on top) */
  params: Record<string, Params>;
  config: BacktestConfig;
  csvFiles: CsvFileInfo[];
}

/** Start a new run of `plan`; resolves with its id once it is stored (the run itself continues in the background) */
export async function startLabRun(plan: LabPlan, ctx: LabContext): Promise<string> {
  if (ctrl) throw new Error("มีการรันอยู่แล้ว — หยุดรอบนั้นก่อน");
  const now = Date.now();
  const window = plan.source === "files" ? null : resolveWindow(plan, now);
  const strategies = strategyIds(plan, ctx.favorites);
  const datasets: LabDatasetState[] = datasetsOf(plan, window, ctx.params, ctx.csvFiles).map((d) => ({ ...d, status: "pending" }));
  if (!strategies.length || !datasets.length) throw new Error("แผนยังไม่ครบ — เลือกข้อมูลและกลยุทธ์ก่อน");
  // Only the settings this run uses, as they are now: continuing later must not pick up newer ones
  const used = new Set([...strategies, ...datasets.flatMap((d) => d.pairs.map((f) => f.split("@")[0]))]);
  const params: Record<string, Params> = {};
  for (const id of used) if (ctx.params[id]) params[id] = { ...ctx.params[id] };
  const config: BacktestConfig = { ...ctx.config, htf: { ...normalizeHtf(ctx.config.htf), enabled: false } };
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
  if (largest > LAB_MAX_SET_RUNS) {
    throw new Error(`ชุดข้อมูลหนึ่งมี ${largest.toLocaleString()} รอบ เกิน ${LAB_MAX_SET_RUNS.toLocaleString()} — ลดจำนวนกลยุทธ์ ระดับความละเอียด หรือตัวกรอง`);
  }
  const pot = potGrid(window, datasets, strategies.length);
  const run: LabRun = {
    id: newRunId(), createdAt: now, updatedAt: now, plan, window, strategies, params, config,
    ...(tuning ? { shape, split: TUNE_SPLIT } : {}),
    ...(variants ? { variants } : {}),
    ...(pot ? { pot } : {}),
    datasets, status: "running",
    runs: datasets.reduce((n, d) => n + runsOf(shape, d.pairs.length), 0),
  };
  const c = new AbortController();
  ctrl = c; // taken before the first await: a second click must not start another run
  try {
    await putRun(run);
  } catch (err) {
    ctrl = null;
    throw err;
  }
  void execute(run, c);
  return run.id;
}

/** Continue a stopped run: the datasets that have not run yet, and the ones that failed */
export async function resumeLabRun(id: string): Promise<void> {
  if (ctrl) throw new Error("มีการรันอยู่แล้ว — หยุดรอบนั้นก่อน");
  const c = new AbortController();
  ctrl = c;
  const run = await getRun(id).catch(() => null);
  if (!run) { ctrl = null; throw new Error("ไม่พบรอบนี้ในเครื่องแล้ว"); }
  void execute({ ...run, datasets: run.datasets.map((d) => (d.status === "error" ? { ...d, status: "pending", error: undefined } : d)) }, c);
}

export function stopLabRun() {
  ctrl?.abort();
}

/** Drop a finished / stopped run from the runner's memory (it was deleted) */
export function forgetLabRun(id: string) {
  if (!ctrl && state.run?.id === id) emit({ run: null, progress: null, finished: [], error: null });
}
