/**
 * What the test lab tries when it looks for better settings:
 *   • parameter sets of an indicator — values around the ones set now, inside the range the indicator allows
 *   • Stop Loss / Take Profit sets — sized from how far the price usually moves in one bar (ATR)
 * Pure functions: the same plan always gives the same sets, in the same order.
 */
import { atr } from "@/lib/engine/math";
import { engineOf, getIndicator, normalizeParams } from "@/lib/engine/registry";
import type { BacktestConfig, IndicatorDef, ParamDef, Params, StopRule } from "@/lib/engine/types";
import type { KlineData } from "@/lib/types/kline";

export type TuneDepth = "fast" | "normal" | "fine";

export const TUNE_DEPTHS: { value: TuneDepth; label: string }[] = [
  { value: "fast", label: "เร็ว" },
  { value: "normal", label: "มาตรฐาน" },
  { value: "fine", label: "ละเอียด" },
];

/** Share of each dataset the settings are chosen on — the rest checks them */
export const TUNE_SPLIT = 0.7;
/** A setup with fewer trades than this in the search part is not picked as "best" (too few to mean anything) */
export const MIN_TUNE_TRADES = 5;

// ─── Parameters ──────────────────────────────────────────────────────────────

/** Values tried per parameter */
const POINTS: Record<TuneDepth, number> = { fast: 3, normal: 5, fine: 7 };
/** Most sets per indicator besides the one set now — every combination when there are fewer, a sample otherwise */
const MAX_SETS: Record<TuneDepth, number> = { fast: 30, normal: 125, fine: 350 };

const decimals = (step: number) => {
  const s = String(step);
  return s.includes("e-") ? Number(s.split("e-")[1]) : (s.split(".")[1]?.length ?? 0);
};

/** Parameters that are numbers the user could change and that apply with the settings made now */
export function tunableParams(def: IndicatorDef, current: Params): ParamDef[] {
  return def.params.filter((pd) =>
    !pd.locked && !pd.toggle && !pd.options && pd.max > pd.min && pd.step > 0
    && (!pd.visibleWhen || current[pd.visibleWhen.key] === pd.visibleWhen.value));
}

/**
 * Values to try for one parameter, around `center` (the value set now): half of it to each side, never past
 * what the indicator allows, on the parameter's own step. The center is always one of them.
 */
export function tuneValues(pd: ParamDef, center: number, depth: TuneDepth): number[] {
  const dec = decimals(pd.step);
  const snap = (x: number) => {
    const v = pd.min + Math.round((Math.min(pd.max, Math.max(pd.min, x)) - pd.min) / pd.step) * pd.step;
    return +Math.min(pd.max, v).toFixed(dec);
  };
  const c = snap(center);
  const points = POINTS[depth];
  let lo = c;
  let hi = c;
  const w = Math.min(Math.abs(c) * 0.5, c - pd.min, pd.max - c);
  if (w >= pd.step) {
    lo = c - w;
    hi = c + w;
  } else {
    const reach = Math.max(Math.abs(c) * 0.5, pd.step * (points - 1));
    const up = pd.max - c >= pd.step;
    const down = c - pd.min >= pd.step;
    if (up && !down) hi = Math.min(pd.max, c + reach); // the value sits at the bottom of the range
    else if (down && !up) lo = Math.max(pd.min, c - reach); // … at the top
    else if (up && down) { lo = c - pd.step; hi = c + pd.step; } // a value of about one step
  }
  const out = new Set<number>([c]);
  for (let i = 0; i < points; i++) out.add(snap(lo + ((hi - lo) * i) / (points - 1)));
  return [...out].sort((a, b) => a - b);
}

/** "fast…" below "slow…" — a pair the other way round is the same strategy mirrored, not a setting worth testing */
function ordered(p: Params): boolean {
  for (const k of Object.keys(p)) {
    if (!/^fast/i.test(k)) continue;
    const other = Object.keys(p).find((x) => x.toLowerCase() === `slow${k.slice(4).toLowerCase()}`);
    if (other && !(p[k] < p[other])) return false;
  }
  return true;
}

const keyOf = (p: Params) => Object.keys(p).sort().map((k) => `${k}=${p[k]}`).join(",");

function seeded(text: string): () => number {
  let a = 2166136261;
  for (let i = 0; i < text.length; i++) a = Math.imul(a ^ text.charCodeAt(i), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface TunePlan {
  /** Parameter sets to run — the first is always the one set now */
  variants: Params[];
  /** Parameters that change, with the values tried */
  tuned: { key: string; label: string; values: number[]; now: number }[];
  /** Every combination of those values, or a sample of them (too many to run all) */
  mode: "grid" | "sample";
  /** Combinations there are (before the ones the indicator rejects are left out) */
  combos: number;
}

/** The page asks for the same plans on every render (the size of the run, the list of step 4) */
const plans = new Map<string, TunePlan>();

/** Parameter sets of one indicator to try around its settings `current` (already normalized) */
export function tunePlan(def: IndicatorDef, current: Params, depth: TuneDepth): TunePlan {
  const id = `${def.id}|${depth}|${keyOf(current)}`;
  let plan = plans.get(id);
  if (!plan) {
    plan = buildPlan(def, current, depth);
    if (plans.size >= 400) plans.clear();
    plans.set(id, plan);
  }
  return plan;
}

function buildPlan(def: IndicatorDef, current: Params, depth: TuneDepth): TunePlan {
  const params = tunableParams(def, current);
  const lists = params.map((pd) => tuneValues(pd, current[pd.key], depth));
  const tuned = params.map((pd, i) => ({ key: pd.key, label: pd.label, values: lists[i], now: current[pd.key] })).filter((t) => t.values.length > 1);
  const variants: Params[] = [current];
  const seen = new Set([keyOf(current)]);
  const add = (p: Params) => {
    const n = normalizeParams(def, p);
    const k = keyOf(n);
    if (seen.has(k) || def.validate?.(n) || !ordered(n)) return;
    seen.add(k);
    variants.push(n);
  };
  const combos = lists.reduce((n, l) => n * l.length, 1);
  const max = MAX_SETS[depth];
  if (combos <= max + 1) {
    const idx = lists.map(() => 0);
    for (let c = 0; c < combos; c++) {
      const p = { ...current };
      params.forEach((pd, i) => { p[pd.key] = lists[i][idx[i]]; });
      add(p);
      for (let i = 0; i < idx.length; i++) {
        if (++idx[i] < lists[i].length) break;
        idx[i] = 0;
      }
    }
    return { variants, tuned, mode: "grid", combos };
  }
  // Too many to run all: first one parameter at a time (what each one does on its own), then a sample of the rest
  const single = lists.reduce((n, l) => n + l.length - 1, 0);
  params.forEach((pd, i) => {
    const values = single <= max * 0.6 ? lists[i] : [lists[i][0], lists[i][lists[i].length - 1]];
    for (const v of values) if (variants.length <= max) add({ ...current, [pd.key]: v });
  });
  const rnd = seeded(`${def.id}|${depth}|${keyOf(current)}`);
  for (let tries = 0; variants.length <= max && tries < max * 20; tries++) {
    const p = { ...current };
    params.forEach((pd, i) => { p[pd.key] = lists[i][Math.floor(rnd() * lists[i].length)]; });
    add(p);
  }
  return { variants, tuned, mode: "sample", combos };
}

/** How one parameter set differs from the base one: "ATR Period 7 · ATR Multiplier 2.3" ("" = the same) */
export function paramDiff(id: string, base: Params | undefined, p: Params | undefined): string {
  const def = getIndicator(id);
  if (!def || !p) return "";
  const b = normalizeParams(def, base);
  return def.params.filter((pd) => p[pd.key] !== undefined && p[pd.key] !== b[pd.key]).map((pd) => `${pd.label} ${p[pd.key]}`).join(" · ");
}

// ─── Stop Loss / Take Profit ────────────────────────────────────────────────

export type TuneStopKind = "atr" | "pct";

export const STOP_KINDS: { value: TuneStopKind; label: string; hint: string }[] = [
  { value: "atr", label: "เท่าของ ATR", hint: "ระยะขยับตามความผันผวน ณ ตอนเข้าไม้" },
  { value: "pct", label: "% ของราคาเข้า", hint: "ระยะคงที่ — คิดจากความผันผวนเฉลี่ยของชุดข้อมูลนั้น" },
];

export interface StopSet {
  sl: StopRule;
  tp: StopRule;
  /** Multiples of the usual bar range (ATR) the set was built from: [stop, target] — target 0 = none. Missing = taken as is from the settings. */
  m?: [number, number];
  kind?: TuneStopKind;
}

/** Stop distances, in multiples of the usual bar range */
const SL_MULT: Record<TuneDepth, number[]> = { fast: [1.5, 3], normal: [1, 1.5, 2, 3], fine: [1, 1.5, 2, 2.5, 3, 4] };
/** Target as a multiple of the stop (reward : risk) — never below 1 */
const REWARD: Record<TuneDepth, number[]> = { fast: [1.5, 3], normal: [1, 1.5, 2, 3], fine: [1, 1.5, 2, 2.5, 3, 4] };

/** The stop distances and the targets (as multiples of the stop) one kind is tried with */
export const stopGrid = (depth: TuneDepth) => ({ sl: SL_MULT[depth], reward: REWARD[depth] });

const NONE: StopRule = { kind: "none", value: 0 };
const isNone = (r: StopRule) => r.kind === "none" || !(r.value > 0);
const round2 = (v: number) => (v >= 10 ? Math.round(v * 10) / 10 : v >= 1 ? Math.round(v * 20) / 20 : Math.round(v * 100) / 100);

/** Whether the trade settings' Stop Loss / Take Profit apply to this indicator (ones that manage their own exits ignore them) */
export function usesStops(id: string, params: Partial<Params> | undefined): boolean {
  const def = getIndicator(id);
  return !!def && engineOf(def, normalizeParams(def, params)).kind === "signal";
}

/** How many sets `stopSets` gives (the one in the settings included) */
export function stopCount(kinds: TuneStopKind[], depth: TuneDepth, config: Pick<BacktestConfig, "stopLoss" | "takeProfit">): number {
  const base = isNone(config.stopLoss) && isNone(config.takeProfit) ? 1 : 2;
  return base + kinds.length * SL_MULT[depth].length * (REWARD[depth].length + 1);
}

/** Median ATR(14) as % of the close: how far the price usually moves in one bar of this dataset */
export function typicalRangePct(klines: KlineData[]): number {
  const a = atr(klines, 14);
  const v: number[] = [];
  const step = Math.max(1, Math.floor(klines.length / 5000));
  for (let i = 14; i < klines.length; i += step) {
    const c = +klines[i].close;
    if (a[i] != null && c > 0) v.push(((a[i] as number) / c) * 100);
  }
  if (!v.length) return 1;
  v.sort((x, y) => x - y);
  return v[v.length >> 1];
}

/**
 * The Stop Loss / Take Profit sets of one dataset: [0] is what the settings say, then every stop distance alone and
 * with every target. "%" sets use the dataset's usual bar range, so a 5-minute chart gets tight stops and a daily one wide ones.
 */
export function stopSets(kinds: TuneStopKind[], depth: TuneDepth, config: Pick<BacktestConfig, "stopLoss" | "takeProfit">, rangePct: number): StopSet[] {
  const out: StopSet[] = [{ sl: config.stopLoss, tp: config.takeProfit }];
  if (!(isNone(config.stopLoss) && isNone(config.takeProfit))) out.push({ sl: NONE, tp: NONE, m: [0, 0] });
  const rule = (kind: TuneStopKind, mult: number): StopRule =>
    mult <= 0 ? NONE : kind === "atr" ? { kind: "atr", value: mult } : { kind: "pct", value: Math.max(0.01, round2(mult * rangePct)) };
  for (const kind of kinds) {
    for (const s of SL_MULT[depth]) {
      out.push({ sl: rule(kind, s), tp: NONE, m: [s, 0], kind });
      for (const r of REWARD[depth]) out.push({ sl: rule(kind, s), tp: rule(kind, s * r), m: [s, s * r], kind });
    }
  }
  return out;
}

const ruleText = (r: StopRule) => (isNone(r) ? "ปิด" : r.kind === "pct" ? `${r.value}%` : `${r.value}×ATR`);

/** The set as it ran on one dataset: "SL 1.5×ATR · TP 3×ATR", "SL 0.8% · TP ปิด" */
export const stopText = (s: StopSet) => `SL ${ruleText(s.sl)} · TP ${ruleText(s.tp)}`;

/** The set whatever the dataset (a "%" set has other numbers on every dataset): "SL % ≈1.5×ATR · TP ≈3×ATR" */
export function stopShape(s: StopSet): string {
  if (!s.m) return `ตามที่ตั้งไว้ (${stopText(s)})`;
  if (s.m[0] === 0 && s.m[1] === 0) return "ไม่ใช้ SL / TP";
  if (s.kind === "pct") return `SL % ≈${s.m[0]}×ATR · TP ${s.m[1] ? `≈${s.m[1]}×ATR` : "ปิด"}`;
  return stopText(s);
}
