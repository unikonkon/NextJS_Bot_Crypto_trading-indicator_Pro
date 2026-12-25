/**
 * Test-lab plan: which datasets (coins × timeframes × period, or CSV files), which strategies and which
 * trend filters one run covers — and how big that run is. Pure functions, shared by the page and the runner.
 */
import type { CsvFileInfo } from "@/app/api/dataShowUI/route";
import { INTERVAL_MINUTES, type Interval } from "@/lib/types/kline";
import { HTF_CHOICES } from "@/lib/engine/htf";
import { getIndicator, htfFits, listIndicators, normalizeParams } from "@/lib/engine/registry";
import { DEFAULT_CONFIG, HTF_MINUTES, type BacktestConfig, type HtfInterval, type Params } from "@/lib/engine/types";
import { fileTfMinutes } from "../../lib/batch";
import { MAX_STORED_BARS, type StoredBarsMeta } from "../../lib/kline-store";
import { inScope, type RankScope } from "../../lib/scope";
import { stopCount, tunePlan, usesStops, type TuneDepth, type TuneStopKind } from "./tune";

export const LAB_TFS: Interval[] = ["1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "6h", "8h", "12h", "1d", "3d", "1w"];
/** Most bars one dataset is run on (memory: every worker holds a copy) — a longer period keeps the newest bars */
export const LAB_MAX_BARS = 600_000;
/** Most backtests of one dataset (their rows are kept in memory together when the results are shown) */
export const LAB_MAX_SET_RUNS = 60_000;
const DAY = 86_400_000;
/** First BTCUSDT bar on Binance */
const EXCHANGE_START = Date.UTC(2017, 7, 17);

export const PERIODS: { id: string; label: string; days: number | null }[] = [
  { id: "1m", label: "1 เดือน", days: 30 },
  { id: "3m", label: "3 เดือน", days: 91 },
  { id: "6m", label: "6 เดือน", days: 182 },
  { id: "1y", label: "1 ปี", days: 365 },
  { id: "2y", label: "2 ปี", days: 730 },
  { id: "4y", label: "4 ปี", days: 1461 },
  { id: "all", label: "ทั้งหมด", days: null },
  { id: "custom", label: "กำหนดเอง", days: 0 },
];

/** Settings taken from a saved strategy instead of the ones set on the chart page */
export interface LabOverride {
  name: string;
  params: Record<string, Params>;
  config: BacktestConfig;
}

export interface LabPlan {
  source: "binance" | "files";
  /** Pairs, e.g. BTCUSDT */
  coins: string[];
  tfs: Interval[];
  /** CSV file names (source "files") */
  files: string[];
  /** PERIODS id */
  period: string;
  /** yyyy-mm-dd, used when period is "custom" (empty `to` = up to now) */
  from: string;
  to: string;
  /** Strategies: every indicator of a group, or the ones picked one by one */
  pick: "scope" | "custom";
  scope: RankScope;
  ids: string[];
  filterOn: boolean;
  filters: string[];
  htfTfs: HtfInterval[];
  /** Try parameter sets around each strategy's settings (see ./tune) */
  tuneOn: boolean;
  tuneDepth: TuneDepth;
  /** Try Stop Loss / Take Profit sets on the strategies that take them from the trade settings */
  stopsOn: boolean;
  stopKinds: TuneStopKind[];
  stopDepth: TuneDepth;
  override: LabOverride | null;
}

/** The same start as the chart page: 4-hour candles, two years, every run with and without the daily trend filter */
export const DEFAULT_PLAN: LabPlan = {
  source: "binance", coins: ["BTCUSDT"], tfs: ["4h"], files: [], period: "2y", from: "", to: "",
  pick: "scope", scope: "all", ids: [], filterOn: true, filters: ["ema_cross"], htfTfs: ["1d"],
  tuneOn: false, tuneDepth: "normal", stopsOn: false, stopKinds: ["atr"], stopDepth: "normal", override: null,
};
/** What the lab started with before: short candles (the ones that lost most to fees) and no filter */
const OLD_DEFAULT: Partial<LabPlan> = { tfs: ["5m", "15m", "1h"], period: "1y", filterOn: false, filters: HTF_CHOICES.map((c) => c.id), htfTfs: ["1d", "3d", "1w"] };

/** The "find better settings" steps as other pages must leave them: a plan sent to the lab runs plain unless it says otherwise */
export const NO_TUNING = { tuneOn: false, stopsOn: false } as const;

export interface LabWindow {
  start: number;
  end: number;
  /** The period ends at "now" — opened on the chart it runs up to the present */
  toNow: boolean;
}

/** The plan's period as times (null when the dates are missing / reversed) */
export function resolveWindow(p: LabPlan, now: number): LabWindow | null {
  if (p.period !== "custom") {
    const days = PERIODS.find((x) => x.id === p.period)?.days;
    // Whole days, so a run later the same day asks for the same start and reuses the stored bars
    const start = days ? Math.floor((now - days * DAY) / DAY) * DAY : EXCHANGE_START;
    return { start, end: now, toNow: true };
  }
  const start = Date.parse(p.from);
  if (!Number.isFinite(start)) return null;
  const to = p.to ? Date.parse(p.to) + DAY - 1 : NaN;
  const end = Number.isFinite(to) ? Math.min(to, now) : now;
  return end > start ? { start: Math.max(start, EXCHANGE_START), end, toNow: !Number.isFinite(to) || to >= now } : null;
}

export interface LabDataset {
  /** `${symbol}|${interval}`, or the file name */
  key: string;
  /** "" when a file name does not say */
  symbol: string;
  interval: string;
  file?: string;
  start: number;
  end: number;
  /** Expected bars (an estimate until the dataset is loaded) */
  bars: number;
  /** The period is longer than LAB_MAX_BARS — only the newest bars are used */
  cut: boolean;
  /** `${filterId}@${timeframe}` pairs tried on this dataset */
  pairs: string[];
}

export const baseOf = (pair: string) => pair.replace(/USDT$/, "");
export const datasetLabel = (d: Pick<LabDataset, "symbol" | "interval" | "key">) => (d.symbol ? `${baseOf(d.symbol)} ${d.interval}`.trim() : d.key.replace(/\.csv$/, ""));

export function strategyIds(p: LabPlan, favorites: string[]): string[] {
  if (p.pick === "custom") return p.ids.filter((id) => !!getIndicator(id));
  return listIndicators().filter((d) => inScope(d, p.scope, favorites)).map((d) => d.id);
}

/** Filter × timeframe pairs that apply to data of `tfMinutes` (the filter must be a larger timeframe) */
function pairsFor(p: LabPlan, tfMinutes: number, params: Record<string, Params>): string[] {
  if (!p.filterOn || tfMinutes <= 0) return [];
  return p.filters
    .filter((id) => !!getIndicator(id))
    .flatMap((id) => p.htfTfs.filter((t) => HTF_MINUTES[t] > tfMinutes && htfFits(id, params[id], t)).map((t) => `${id}@${t}`));
}

export function datasetsOf(p: LabPlan, win: LabWindow | null, params: Record<string, Params>, csvFiles: CsvFileInfo[]): LabDataset[] {
  if (p.source === "files") {
    return csvFiles.filter((f) => p.files.includes(f.file)).map((f) => ({
      key: f.file, symbol: f.symbol ?? "", interval: f.interval ?? "", file: f.file, start: f.from, end: f.to, bars: f.bars, cut: false,
      // Higher-timeframe bars are downloaded by pair — a file that does not name its pair runs unfiltered
      pairs: f.symbol ? pairsFor(p, fileTfMinutes(f), params) : [],
    }));
  }
  if (!win) return [];
  const tfs = LAB_TFS.filter((t) => p.tfs.includes(t));
  return p.coins.flatMap((symbol) => tfs.map((interval) => {
    const tfMs = INTERVAL_MINUTES[interval] * 60_000;
    const want = Math.ceil((win.end - win.start) / tfMs);
    const cut = want > LAB_MAX_BARS;
    return {
      key: `${symbol}|${interval}`, symbol, interval, start: cut ? win.end - LAB_MAX_BARS * tfMs : win.start, end: win.end,
      bars: Math.min(want, LAB_MAX_BARS), cut, pairs: pairsFor(p, INTERVAL_MINUTES[interval], params),
    };
  }));
}

/** Whether a dataset goes through the local bar store (larger ones are downloaded for the run only) */
export const usesStore = (d: LabDataset, keep: boolean) => keep && !d.file && d.bars <= MAX_STORED_BARS;

/** How many setups one strategy runs with on a dataset: parameter sets × Stop Loss / Take Profit sets (× its filters + 1) */
export interface LabShape {
  p: number;
  x: number;
}

/** Parameter sets and Stop Loss / Take Profit sets of every strategy, as the plan asks for them */
export function shapeOf(p: LabPlan, strategies: string[], params: Record<string, Params>, config: BacktestConfig): LabShape[] {
  const stops = p.stopsOn && p.stopKinds.length ? stopCount(p.stopKinds, p.stopDepth, config) : 1;
  return strategies.map((id) => {
    const def = getIndicator(id);
    if (!def) return { p: 1, x: 1 };
    return {
      p: p.tuneOn ? tunePlan(def, normalizeParams(def, params[id]), p.tuneDepth).variants.length : 1,
      x: stops > 1 && usesStops(id, params[id]) ? stops : 1,
    };
  });
}

export const runsOf = (shape: LabShape[], pairs: number) => shape.reduce((n, s) => n + s.p * s.x * (pairs + 1), 0);

export interface LabSize {
  window: LabWindow | null;
  sets: (LabDataset & { have: number })[];
  strategies: string[];
  /** Aligned with `strategies` */
  shape: LabShape[];
  /** Backtests of the largest dataset (see LAB_MAX_SET_RUNS) */
  setRuns: number;
  runs: number;
  bars: number;
  /** Bars still to download */
  toLoad: number;
  /** Compute work in bar × run units (a filtered run reuses the indicator, so it counts for less) */
  work: number;
}

export function sizeOf(p: LabPlan, ctx: {
  now: number; favorites: string[]; params: Record<string, Params>; csvFiles: CsvFileInfo[]; stored: StoredBarsMeta[]; keep: boolean;
  /** Trade settings of the run (decides whether "no stops" is one of the Stop Loss / Take Profit sets) */
  config?: BacktestConfig;
}): LabSize {
  const window = p.source === "files" ? null : resolveWindow(p, ctx.now);
  const strategies = strategyIds(p, ctx.favorites);
  const sets = datasetsOf(p, window, ctx.params, ctx.csvFiles).map((d) => {
    let have = d.file ? d.bars : 0;
    if (usesStore(d, ctx.keep)) {
      const m = ctx.stored.find((x) => x.symbol === d.symbol && x.interval === d.interval);
      const tfMs = INTERVAL_MINUTES[d.interval as Interval] * 60_000;
      if (m) have = Math.min(d.bars, Math.max(0, Math.floor((Math.min(d.end, m.to + tfMs) - Math.max(d.start, m.from)) / tfMs)));
    }
    return { ...d, have };
  });
  const shape = shapeOf(p, strategies, ctx.params, ctx.config ?? DEFAULT_CONFIG);
  return {
    window, sets, strategies, shape,
    setRuns: sets.reduce((n, s) => Math.max(n, runsOf(shape, s.pairs.length)), 0),
    runs: sets.reduce((n, s) => n + runsOf(shape, s.pairs.length), 0),
    bars: sets.reduce((n, s) => n + s.bars, 0),
    toLoad: sets.reduce((n, s) => n + (s.bars - s.have), 0),
    work: sets.reduce((n, s) => n + workOf(s.bars, shape, s.pairs.length), 0),
  };
}

/**
 * Compute work of one dataset in bar × run units. The indicator is computed once per parameter set — every other
 * backtest of that set (a filter, other stops) reuses it, so it counts for less.
 */
export const workOf = (bars: number, shape: LabShape[], pairs: number) =>
  bars * shape.reduce((n, s) => n + s.p * (1 + (s.x * (pairs + 1) - 1) * 0.35), 0);

// ─── Speed (measured on this device, for the time estimate) ──────────────────

const SPEED_KEY = "lab.speed";
export interface LabSpeed {
  /** Bars downloaded per second */
  load: number;
  /** Work units per second */
  work: number;
}
const DEFAULT_SPEED: LabSpeed = { load: 15000, work: 12e6 };

export function readSpeed(): LabSpeed {
  try {
    const s = JSON.parse(window.localStorage.getItem(SPEED_KEY) ?? "null") as Partial<LabSpeed> | null;
    return { load: s?.load && s.load > 0 ? s.load : DEFAULT_SPEED.load, work: s?.work && s.work > 0 ? s.work : DEFAULT_SPEED.work };
  } catch {
    return DEFAULT_SPEED;
  }
}

/** Smallest measurement worth keeping: below it the time is mostly overhead (starting workers, one request) */
const MIN_SAMPLE: LabSpeed = { load: 5000, work: 3e6 };
/** Seconds per dataset that do not depend on its size (handing the bars to the workers, storing the rows) */
const DATASET_OVERHEAD = 0.4;

/** Blend a new measurement into the stored speed */
export function recordSpeed(kind: keyof LabSpeed, units: number, seconds: number) {
  if (units < MIN_SAMPLE[kind] || seconds <= 0.3) return;
  try {
    const cur = readSpeed();
    const known = window.localStorage.getItem(SPEED_KEY) !== null;
    const v = units / seconds;
    window.localStorage.setItem(SPEED_KEY, JSON.stringify({ ...cur, [kind]: known ? cur[kind] * 0.6 + v * 0.4 : v }));
  } catch {
    /* storage blocked — the default speeds are used */
  }
}

export const estimateSeconds = (size: Pick<LabSize, "toLoad" | "work" | "sets">, speed: LabSpeed) =>
  size.toLoad / speed.load + size.work / speed.work + size.sets.length * DATASET_OVERHEAD;

// ─── Plan in localStorage (shared with useLocalState) ────────────────────────

export const PLAN_KEY = "lab.plan";

/**
 * Change the lab's plan from another page (e.g. "test this strategy on more coins") before opening the lab.
 * The "find better settings" steps are switched off unless the patch sets them: they multiply the run.
 */
export function sendToLab(patch: Partial<LabPlan> | ((cur: LabPlan) => Partial<LabPlan>)) {
  try {
    const raw = window.localStorage.getItem(PLAN_KEY);
    const cur: LabPlan = { ...DEFAULT_PLAN, ...(raw ? (JSON.parse(raw) as Partial<LabPlan>) : {}) };
    window.localStorage.setItem(PLAN_KEY, JSON.stringify({ ...cur, ...NO_TUNING, ...(typeof patch === "function" ? patch(cur) : patch) }));
  } catch {
    /* storage blocked — the lab opens with its last plan */
  }
}

/**
 * Before the plan is read: one that still has the timeframes, period and filters the lab used to start with was
 * never set up — it moves to the new start. Coins and strategies picked on it stay.
 */
export function preparePlan() {
  try {
    const raw = window.localStorage.getItem(PLAN_KEY);
    if (!raw) return;
    const cur = JSON.parse(raw) as Partial<LabPlan>;
    const keys = Object.keys(OLD_DEFAULT) as (keyof LabPlan)[];
    if (!keys.every((k) => JSON.stringify(cur[k]) === JSON.stringify(OLD_DEFAULT[k]))) return;
    const next = Object.fromEntries(keys.map((k) => [k, DEFAULT_PLAN[k]]));
    window.localStorage.setItem(PLAN_KEY, JSON.stringify({ ...cur, ...next }));
  } catch {
    /* storage blocked — the lab opens with its built-in plan */
  }
}

// ─── "Run it right away" handed over from another page ───────────────────────

const AUTORUN_KEY = "lab.autorun";

/** Ask the lab to start the plan as soon as it opens (set together with `sendToLab`, just before navigating there) */
export function requestLabRun() {
  try {
    window.sessionStorage.setItem(AUTORUN_KEY, "1");
  } catch {
    /* storage blocked — the user presses Run in the lab */
  }
}

/** Whether a run was requested — reading it clears the request */
export function takeLabRun(): boolean {
  try {
    const on = window.sessionStorage.getItem(AUTORUN_KEY) === "1";
    window.sessionStorage.removeItem(AUTORUN_KEY);
    return on;
  } catch {
    return false;
  }
}

/** yyyy-mm-dd (UTC) — the format of the plan's custom period */
export const planDate = (t: number) => new Date(t).toISOString().slice(0, 10);
