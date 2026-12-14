/** Turns the stored rows of a run into what the result views show. */
import { getIndicator } from "@/lib/engine/registry";
import { scoreOf, type LabDatasetState, type LabRow, type LabRun } from "./store";

export interface StrategyStat {
  s: string;
  /** Setup shown — the one that did best on average: filter (null = unfiltered), parameter set and stop set (0 = as it was set) */
  f: string | null;
  p: number;
  x: number;
  avg: number;
  /** Average of the runs as they were set (unfiltered, settings untouched) on the same datasets — what the setup is compared with */
  base: number;
  /** Datasets it ran on / with a profit */
  n: number;
  profitable: number;
  beatHold: number;
  worst: { key: string; ret: number };
  best: { key: string; ret: number };
  trades: number;
  dd: number;
  win: number;
  /** Runs that look for settings: average return on the part the setup was chosen on, and on the part that checks it */
  train?: number;
  test?: number;
}

export interface FilterStat {
  f: string;
  /** Strategy × dataset pairs compared */
  n: number;
  improved: number;
  /** Average change of the return against the unfiltered run of the same strategy on the same dataset */
  delta: number;
  avg: number;
  /** Most profitable strategy × dataset with this filter */
  best: { row: LabRow; key: string } | null;
  /** Average share (0–1) of the evaluated bars where the filter had no direction (too little higher-timeframe history) */
  unknown: number;
}

/**
 * One value of one parameter: the average over every parameter set that has it (whatever the other parameters are),
 * with the trade settings as they were — no filter, the stops untouched — so only the parameters differ.
 */
export interface ValueStat {
  v: number;
  n: number;
  ret: number;
  train: number;
  /** null when the rows have no check part */
  test: number | null;
}

export interface ParamStat {
  key: string;
  label: string;
  /** The value it had before the run */
  now: number;
  values: ValueStat[];
}

export interface TuneStat {
  s: string;
  /** Parameter sets tried */
  sets: number;
  params: ParamStat[];
}

/** One Stop Loss / Take Profit set against the trade settings as they were, same strategy, parameters, filter and dataset */
export interface StopStat {
  x: number;
  n: number;
  improved: number;
  delta: number;
  avg: number;
  /** Average change on the check part (null when the rows have none) */
  test: number | null;
  best: { row: LabRow; key: string } | null;
}

export interface LabSummary {
  done: LabDatasetState[];
  /** `rowKey` → row */
  byKey: Map<string, LabRow>;
  /** Dataset → the best setup of every strategy, best first */
  bestIn: Map<string, LabRow[]>;
  /** Dataset → every row that ran (each strategy with each setup) */
  rowsIn: Map<string, LabRow[]>;
  perStrategy: StrategyStat[];
  filters: FilterStat[];
  /** Per strategy: what each value of each parameter did on average (runs that try parameter sets) */
  tune: TuneStat[];
  /** Strategies whose parameter sets were tried but none could run (the data is shorter than their warm-up) */
  tuneFailed: string[];
  /** Stop Loss / Take Profit sets, most helpful first (runs that try them) */
  stops: StopStat[];
  /** The rows carry the two parts of the data (the run looked for settings) */
  parts: boolean;
  /** Strategies whose best setup still made a profit on the check part */
  passed: number;
  champion: { row: LabRow; key: string } | null;
  failed: number;
}

export const rowKey = (s: string, datasetKey: string, f: string | null, p = 0, x = 0) => `${s}|${datasetKey}|${f}|${p}|${x}`;
/** The run as it was set — what every other setup of the strategy on that dataset is compared with */
export const baseKey = (s: string, datasetKey: string) => rowKey(s, datasetKey, null);

interface Group {
  s: string;
  f: string | null;
  p: number;
  x: number;
  items: { key: string; row: LabRow }[];
}

export function summarize(run: LabRun, rows: Map<string, LabRow[]>): LabSummary | null {
  const done = run.datasets.filter((d) => d.status === "done" && rows.has(d.key));
  if (!done.length) return null;
  const byKey = new Map<string, LabRow>();
  const bestIn = new Map<string, LabRow[]>();
  const rowsIn = new Map<string, LabRow[]>();
  const groups = new Map<string, Group>();
  let champion: LabSummary["champion"] = null;
  let failed = 0;
  let parts = false;

  for (const d of done) {
    const top = new Map<string, LabRow>();
    const ok: LabRow[] = [];
    rowsIn.set(d.key, ok);
    for (const r of rows.get(d.key)!) {
      if (r.e) { failed++; continue; }
      ok.push(r);
      if (r.a) parts = true;
      const p = r.p ?? 0;
      const x = r.x ?? 0;
      byKey.set(rowKey(r.s, d.key, r.f, p, x), r);
      const gk = `${r.s}|${r.f}|${p}|${x}`;
      const g = groups.get(gk);
      if (g) g.items.push({ key: d.key, row: r });
      else groups.set(gk, { s: r.s, f: r.f, p, x, items: [{ key: d.key, row: r }] });
      const cur = top.get(r.s);
      if (!cur || scoreOf(r) > scoreOf(cur)) top.set(r.s, r);
      if (!champion || r.ret > champion.row.ret) champion = { row: r, key: d.key };
    }
    bestIn.set(d.key, [...top.values()].sort((a, b) => scoreOf(b) - scoreOf(a)));
  }

  const avg = (items: { row: LabRow }[], f: (r: LabRow) => number) => items.reduce((a, x) => a + f(x.row), 0) / items.length;
  const ret = (r: LabRow) => r.ret;
  const byStrategy = new Map<string, Group[]>();
  for (const g of groups.values()) {
    const list = byStrategy.get(g.s);
    if (list) list.push(g);
    else byStrategy.set(g.s, [g]);
  }
  const perStrategy: StrategyStat[] = [];
  for (const s of run.strategies) {
    const base = groups.get(`${s}|null|0|0`);
    if (!base) continue;
    // A setup must have run on at least half of the datasets to be shown as the strategy's best
    let top = base;
    let topScore = avg(base.items, scoreOf);
    for (const g of byStrategy.get(s) ?? []) {
      if (g === base || g.items.length * 2 < done.length) continue;
      const score = avg(g.items, scoreOf);
      if (score > topScore) { top = g; topScore = score; }
    }
    const keys = new Set(top.items.map((x) => x.key));
    const baseOn = base.items.filter((x) => keys.has(x.key));
    const worst = top.items.reduce((a, x) => (x.row.ret < a.row.ret ? x : a));
    const best = top.items.reduce((a, x) => (x.row.ret > a.row.ret ? x : a));
    const split = top.items.every((x) => x.row.a && x.row.b);
    perStrategy.push({
      s, f: top.f, p: top.p, x: top.x, avg: avg(top.items, ret), base: baseOn.length ? avg(baseOn, ret) : avg(base.items, ret),
      n: top.items.length, profitable: top.items.filter((x) => x.row.ret > 0).length, beatHold: top.items.filter((x) => x.row.ret > x.row.hold).length,
      worst: { key: worst.key, ret: worst.row.ret }, best: { key: best.key, ret: best.row.ret },
      trades: Math.round(avg(top.items, (r) => r.n)), dd: avg(top.items, (r) => r.dd), win: avg(top.items, (r) => r.win),
      ...(split ? { train: avg(top.items, (r) => r.a!.ret), test: avg(top.items, (r) => r.b!.ret) } : {}),
    });
  }

  // Filters and stop sets: each against the same strategy with the same other settings on the same dataset
  const filters: FilterStat[] = [];
  const byFilter = new Map<string, { n: number; improved: number; delta: number; sum: number; unknown: number; best: FilterStat["best"] }>();
  const byStop = new Map<number, { n: number; improved: number; delta: number; sum: number; test: number; tested: number; best: StopStat["best"] }>();
  for (const g of groups.values()) {
    if (g.f) {
      let st = byFilter.get(g.f);
      if (!st) { st = { n: 0, improved: 0, delta: 0, sum: 0, unknown: 0, best: null }; byFilter.set(g.f, st); }
      for (const { key, row } of g.items) {
        const b = byKey.get(rowKey(row.s, key, null, g.p, g.x));
        if (!b) continue;
        st.n++;
        st.sum += row.ret;
        st.delta += row.ret - b.ret;
        st.unknown += row.u ?? 0;
        if (row.ret > b.ret) st.improved++;
        if (!st.best || row.ret > st.best.row.ret) st.best = { row, key };
      }
    }
    if (g.x) {
      let st = byStop.get(g.x);
      if (!st) { st = { n: 0, improved: 0, delta: 0, sum: 0, test: 0, tested: 0, best: null }; byStop.set(g.x, st); }
      for (const { key, row } of g.items) {
        const b = byKey.get(rowKey(row.s, key, g.f, g.p, 0));
        if (!b) continue;
        st.n++;
        st.sum += row.ret;
        st.delta += row.ret - b.ret;
        if (row.b && b.b) { st.test += row.b.ret - b.b.ret; st.tested++; }
        if (row.ret > b.ret) st.improved++;
        if (!st.best || scoreOf(row) > scoreOf(st.best.row)) st.best = { row, key };
      }
    }
  }
  for (const [f, st] of byFilter) if (st.n) filters.push({ f, n: st.n, improved: st.improved, delta: st.delta / st.n, avg: st.sum / st.n, best: st.best, unknown: st.unknown / st.n });
  filters.sort((a, b) => b.delta - a.delta);
  const stops: StopStat[] = [];
  for (const [x, st] of byStop) if (st.n) stops.push({ x, n: st.n, improved: st.improved, delta: st.delta / st.n, avg: st.sum / st.n, test: st.tested ? st.test / st.tested : null, best: st.best });
  stops.sort((a, b) => b.delta - a.delta);

  // Parameters: what each value did on average over the parameter sets that have it (other settings as they were)
  const tune: TuneStat[] = [];
  const tuneFailed: string[] = [];
  for (const s of run.strategies) {
    const sets = run.variants?.[s];
    const def = getIndicator(s);
    if (!sets || sets.length < 2 || !def) continue;
    const keys = def.params.filter((pd) => sets.some((v) => v[pd.key] !== sets[0][pd.key]));
    const acc = new Map<string, Map<number, { n: number; ret: number; train: number; test: number; tested: number }>>(keys.map((pd) => [pd.key, new Map()]));
    for (const g of byStrategy.get(s) ?? []) {
      const set = sets[g.p];
      if (!set || g.f || g.x) continue;
      for (const pd of keys) {
        const m = acc.get(pd.key)!;
        let st = m.get(set[pd.key]);
        if (!st) { st = { n: 0, ret: 0, train: 0, test: 0, tested: 0 }; m.set(set[pd.key], st); }
        for (const { row } of g.items) {
          st.n++;
          st.ret += row.ret;
          st.train += row.a ? row.a.ret : row.ret;
          if (row.b) { st.test += row.b.ret; st.tested++; }
        }
      }
    }
    // A parameter has no values when every backtest of the strategy failed — nothing to show for it
    const params = keys.map((pd) => ({
      key: pd.key, label: pd.label, now: sets[0][pd.key],
      values: [...acc.get(pd.key)!.entries()].sort((a, b) => a[0] - b[0])
        .map(([v, st]) => ({ v, n: st.n, ret: st.ret / st.n, train: st.train / st.n, test: st.tested ? st.test / st.tested : null })),
    })).filter((pm) => pm.values.length > 0);
    if (params.length) tune.push({ s, sets: sets.length, params });
    else tuneFailed.push(s);
  }

  return {
    done, byKey, bestIn, rowsIn, perStrategy, filters, tune, tuneFailed, stops, parts,
    passed: perStrategy.filter((s) => s.test !== undefined && s.test > 0).length,
    champion, failed,
  };
}

export type StrategySort = "avg" | "test" | "worst" | "profitable" | "win" | "dd" | "trades";

export const STRATEGY_SORTS: { value: StrategySort; label: string; parts?: boolean }[] = [
  { value: "avg", label: "กำไรเฉลี่ย" },
  { value: "test", label: "กำไรช่วงตรวจ", parts: true },
  { value: "profitable", label: "จำนวนชุดที่กำไร" },
  { value: "worst", label: "ชุดที่แย่สุด (เสียน้อยสุด)" },
  { value: "win", label: "อัตราชนะ" },
  { value: "dd", label: "Drawdown ต่ำ" },
  { value: "trades", label: "จำนวนเทรด" },
];

export function sortStrategies(list: StrategyStat[], by: StrategySort): StrategyStat[] {
  const v = (s: StrategyStat) =>
    by === "avg" ? s.avg : by === "test" ? s.test ?? -Infinity : by === "worst" ? s.worst.ret : by === "profitable" ? s.profitable / s.n
      : by === "win" ? s.win : by === "trades" ? s.trades : -s.dd;
  return [...list].sort((a, b) => v(b) - v(a) || b.avg - a.avg);
}
