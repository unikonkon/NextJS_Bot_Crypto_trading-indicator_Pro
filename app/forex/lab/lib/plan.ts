/**
 * Plan of the Forex test lab: which datasets (pairs × timeframes × period), which strategies and which trend
 * filters one run covers, how big that run is — and how many credits of the data key it has to spend first.
 * Pure functions, shared by the page and the runner.
 *
 * The plan is the crypto lab's plan (app/klines/lab) with forex meanings: `coins` holds pair ids ("EURUSD"),
 * there are no CSV files, and `source` is always the live one. Keeping that shape lets the lab's result views,
 * its summaries and its "look for better settings" steps be used as they are.
 */
import { HTF_CHOICES } from "@/lib/engine/htf";
import { getIndicator, htfFits, htfWarmupBars } from "@/lib/engine/registry";
import { DEFAULT_CONFIG, HTF_MINUTES, type BacktestConfig, type HtfInterval, type Params } from "@/lib/engine/types";
import { FX_BASE, FX_HTF, FX_TFS, FX_TF_MINUTES, isFxTf, type FxBaseTf, type FxTf } from "@/lib/forex/bars";
import { fxIndicators, fxUsable } from "@/lib/forex/indicators";
import { FX_PAIRS, fxPair } from "@/lib/forex/pairs";
import { runsOf, shapeOf, workOf, type LabDataset, type LabPlan, type LabShape, type LabWindow } from "@/app/klines/lab/lib/plan";
import { inScope } from "@/app/klines/lib/scope";
import { FX_MAX_BASE, fxBarsBetween, fxCalendarMs, fxLack, fxNeeds, type FxBlock, type FxNeed } from "../../lib/plan";

export interface FxLabPlan extends LabPlan {
  /** Run on the candles this device has and fetch nothing (datasets without candles fail instead) */
  offline: boolean;
}

export const FX_LAB_TFS: FxTf[] = FX_TFS;
/** Most provider candles one dataset is built from — a longer period keeps the newest ones */
export const FX_LAB_MAX_BASE = FX_MAX_BASE;
const DAY = 86_400_000;

export const FX_PERIODS: { id: string; label: string; days: number }[] = [
  { id: "1m", label: "1 เดือน", days: 30 },
  { id: "3m", label: "3 เดือน", days: 91 },
  { id: "6m", label: "6 เดือน", days: 182 },
  { id: "1y", label: "1 ปี", days: 365 },
  { id: "2y", label: "2 ปี", days: 730 },
  { id: "3y", label: "3 ปี", days: 1096 },
  { id: "5y", label: "5 ปี", days: 1826 },
  { id: "custom", label: "กำหนดเอง", days: 0 },
];

/** The recommended trend filters that work without volume */
export const FX_REC_FILTERS = HTF_CHOICES.map((c) => c.id).filter(fxUsable);

export const FX_DEFAULT_PLAN: FxLabPlan = {
  source: "binance", coins: ["EURUSD"], tfs: ["1h", "4h", "1d"], files: [], period: "1y", from: "", to: "",
  pick: "scope", scope: "all", ids: [], filterOn: false, filters: FX_REC_FILTERS, htfTfs: ["1d", "1w"],
  tuneOn: false, tuneDepth: "normal", stopsOn: false, stopKinds: ["atr"], stopDepth: "normal", override: null, offline: false,
};

export const FX_PLAN_KEY = "fxlab.plan";

/** A stored plan with whatever forex cannot use taken out */
export function cleanFxPlan(p: Partial<FxLabPlan>): FxLabPlan {
  const plan = { ...FX_DEFAULT_PLAN, ...p };
  return {
    ...plan, source: "binance", files: [],
    coins: plan.coins.filter((c) => !!fxPair(c)),
    tfs: plan.tfs.filter(isFxTf),
    ids: plan.ids.filter(fxUsable),
    filters: plan.filters.filter(fxUsable),
    htfTfs: plan.htfTfs.filter((t) => FX_HTF.includes(t)),
    period: FX_PERIODS.some((x) => x.id === plan.period) ? plan.period : "1y",
  };
}

export const fxSymbol = (id: string) => fxPair(id)?.symbol ?? id;
export const fxSetLabel = (d: Pick<LabDataset, "symbol" | "interval">) => `${fxSymbol(d.symbol)} ${d.interval}`;

/** The plan's period as times (null when the dates are missing / reversed) */
export function resolveFxWindow(p: FxLabPlan, now: number): LabWindow | null {
  if (p.period !== "custom") {
    const days = FX_PERIODS.find((x) => x.id === p.period)?.days ?? 365;
    // Whole days, so a run later the same day asks for the same start
    return { start: Math.floor((now - days * DAY) / DAY) * DAY, end: now, toNow: true };
  }
  const start = Date.parse(p.from);
  if (!Number.isFinite(start)) return null;
  const to = p.to ? Date.parse(p.to) + DAY - 1 : NaN;
  const end = Number.isFinite(to) ? Math.min(to, now) : now;
  return end > start ? { start, end, toNow: !Number.isFinite(to) || to >= now } : null;
}

export function fxStrategyIds(p: FxLabPlan, favorites: string[]): string[] {
  if (p.pick === "custom") return p.ids.filter((id) => fxUsable(id) && !!getIndicator(id));
  return fxIndicators().filter((d) => inScope(d, p.scope, favorites)).map((d) => d.id);
}

/** Filter × timeframe pairs that apply to candles of `tfMinutes` (the filter must be a larger timeframe, built from 1h candles) */
function pairsFor(p: FxLabPlan, tfMinutes: number, params: Record<string, Params>): string[] {
  if (!p.filterOn) return [];
  return p.filters
    .filter((id) => fxUsable(id) && !!getIndicator(id))
    .flatMap((id) => p.htfTfs.filter((t) => FX_HTF.includes(t) && HTF_MINUTES[t] > tfMinutes && htfFits(id, params[id], t)).map((t) => `${id}@${t}`));
}

export function fxDatasetsOf(p: FxLabPlan, win: LabWindow | null, params: Record<string, Params>): LabDataset[] {
  if (!win) return [];
  const tfs = FX_LAB_TFS.filter((t) => (p.tfs as string[]).includes(t));
  return p.coins.filter((c) => !!fxPair(c)).flatMap((symbol) => tfs.map((tf) => {
    const base = FX_BASE[tf].tf;
    const cut = fxBarsBetween(win.start, win.end, base) > FX_LAB_MAX_BASE;
    const start = cut ? win.end - FX_LAB_MAX_BASE * fxCalendarMs(base) : win.start;
    return {
      key: `${symbol}|${tf}`, symbol, interval: tf, start, end: win.end, bars: fxBarsBetween(start, win.end, tf), cut,
      pairs: pairsFor(p, FX_TF_MINUTES[tf], params),
    };
  }));
}

// ─── Candles a run needs, and what fetching the missing ones costs ───────────

export interface FxSetNeed {
  /** Pair id */
  pair: string;
  need: FxNeed;
}

/** Candles one dataset needs: its own, and the 1h candles its trend filters are built from (with their warm-up) */
export function fxSetNeeds(d: LabDataset, toNow: boolean, params: Record<string, Params>): FxNeed[] {
  const tf = d.interval as FxTf;
  const source = { kind: "range" as const, start: d.start, end: toNow ? null : d.end };
  // The warm-up of the filters, per filter timeframe
  const warm = new Map<HtfInterval, number>();
  for (const f of d.pairs) {
    const [id, t] = f.split("@") as [string, HtfInterval];
    const bars = htfWarmupBars({ enabled: true, interval: t, indicator: id, params: { [id]: params[id] ?? {} } });
    warm.set(t, Math.max(warm.get(t) ?? 0, bars));
  }
  const out: FxNeed[] = [];
  const add = (n: FxNeed | null) => { if (n) out.push(n); };
  if (!warm.size) add(fxNeeds(tf, source, null).main);
  for (const [interval, warmBars] of warm) {
    const n = fxNeeds(tf, source, { interval, warmBars });
    add(n.main);
    add(n.filter);
  }
  return mergeNeeds(out);
}

/** One need per provider timeframe: the earliest start, the latest end */
function mergeNeeds(list: FxNeed[]): FxNeed[] {
  const by = new Map<FxBaseTf, FxNeed>();
  for (const n of list) {
    const cur = by.get(n.tf);
    if (!cur) { by.set(n.tf, { ...n }); continue; }
    by.set(n.tf, {
      tf: n.tf,
      from: Math.min(cur.from ?? Infinity, n.from ?? Infinity),
      to: cur.to === null || n.to === null ? null : Math.max(cur.to, n.to),
    });
  }
  return [...by.values()];
}

/** Every block of candles a run reads, one per pair and provider timeframe */
export function fxRunNeeds(sets: LabDataset[], toNow: boolean, params: Record<string, Params>): FxSetNeed[] {
  const by = new Map<string, FxNeed[]>();
  for (const d of sets) by.set(d.symbol, [...(by.get(d.symbol) ?? []), ...fxSetNeeds(d, toNow, params)]);
  return [...by].flatMap(([pair, needs]) => mergeNeeds(needs).map((need) => ({ pair, need })));
}

export type FxStored = (FxBlock & { pair: string; tf: FxBaseTf })[];

export interface FxLabSize {
  window: LabWindow | null;
  sets: LabDataset[];
  strategies: string[];
  /** Aligned with `strategies` */
  shape: LabShape[];
  /** Backtests of the largest dataset */
  setRuns: number;
  runs: number;
  bars: number;
  /** Compute work in bar × run units */
  work: number;
  /** Blocks of candles (pair × provider timeframe) the run reads, and how many of them the device lacks part of */
  blocks: number;
  lacking: number;
  /** Requests (credits) fetching what is lacking would make — an estimate */
  credits: number;
}

export function fxSizeOf(p: FxLabPlan, ctx: {
  now: number; favorites: string[]; params: Record<string, Params>; stored: FxStored;
  /** Trade settings of the run (decides whether "no stops" is one of the Stop Loss / Take Profit sets) */
  config?: BacktestConfig;
}): FxLabSize {
  const window = resolveFxWindow(p, ctx.now);
  const strategies = fxStrategyIds(p, ctx.favorites);
  const sets = fxDatasetsOf(p, window, ctx.params);
  const shape = shapeOf(p, strategies, ctx.params, ctx.config ?? DEFAULT_CONFIG);
  const needs = fxRunNeeds(sets, window?.toNow ?? false, ctx.params);
  const lacks = needs.map(({ pair, need }) => fxLack(need, ctx.stored.find((b) => b.pair === pair && b.tf === need.tf) ?? null, ctx.now));
  return {
    window, sets, strategies, shape,
    setRuns: sets.reduce((n, s) => Math.max(n, runsOf(shape, s.pairs.length)), 0),
    runs: sets.reduce((n, s) => n + runsOf(shape, s.pairs.length), 0),
    bars: sets.reduce((n, s) => n + s.bars, 0),
    work: sets.reduce((n, s) => n + workOf(s.bars, shape, s.pairs.length), 0),
    blocks: needs.length,
    lacking: lacks.filter((l) => l.credits > 0).length,
    credits: lacks.reduce((n, l) => n + l.credits, 0),
  };
}

/** Seconds a run takes on this device: the computing, plus the fetching (the provider allows 8 requests a minute) */
export const fxEstimateSeconds = (size: Pick<FxLabSize, "work" | "sets" | "credits">, workPerSecond: number, offline: boolean) =>
  size.work / workPerSecond + size.sets.length * 0.4 + (offline ? 0 : size.credits <= 8 ? size.credits * 1.5 : (size.credits / 8) * 60);

/** The pairs offered as quick picks */
export const FX_MAJORS = FX_PAIRS.filter((x) => x.group === "major").map((x) => x.id);
export const FX_ALL = FX_PAIRS.map((x) => x.id);

/** Change the Forex lab's plan from another page before opening it; the "find better settings" steps are switched off unless the patch sets them */
export function sendToFxLab(patch: Partial<FxLabPlan> | ((cur: FxLabPlan) => Partial<FxLabPlan>)) {
  try {
    const raw = window.localStorage.getItem(FX_PLAN_KEY);
    const cur = cleanFxPlan(raw ? (JSON.parse(raw) as Partial<FxLabPlan>) : {});
    window.localStorage.setItem(FX_PLAN_KEY, JSON.stringify({ ...cur, tuneOn: false, stopsOn: false, ...(typeof patch === "function" ? patch(cur) : patch) }));
  } catch {
    /* storage blocked — the lab opens with its last plan */
  }
}
