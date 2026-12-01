/** Turns the stored rows of a run into what the result views show. */
import type { LabDatasetState, LabRow, LabRun } from "./store";

export interface StrategyStat {
  s: string;
  /** Setup shown: the filter that did best on average, or null = unfiltered */
  f: string | null;
  avg: number;
  /** Average of the unfiltered runs on the same datasets (what the filter is compared with) */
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

export interface LabSummary {
  done: LabDatasetState[];
  /** `${strategy}|${datasetKey}|${filter}` → row */
  byKey: Map<string, LabRow>;
  /** Dataset → the best setup of every strategy, best first */
  bestIn: Map<string, LabRow[]>;
  /** Dataset → every row that ran (each strategy unfiltered and with each filter) */
  rowsIn: Map<string, LabRow[]>;
  perStrategy: StrategyStat[];
  filters: FilterStat[];
  champion: { row: LabRow; key: string } | null;
  failed: number;
}

export const rowKey = (s: string, datasetKey: string, f: string | null) => `${s}|${datasetKey}|${f}`;

export function summarize(run: LabRun, rows: Map<string, LabRow[]>): LabSummary | null {
  const done = run.datasets.filter((d) => d.status === "done" && rows.has(d.key));
  if (!done.length) return null;
  const byKey = new Map<string, LabRow>();
  const bestIn = new Map<string, LabRow[]>();
  const rowsIn = new Map<string, LabRow[]>();
  const groups = new Map<string, { s: string; f: string | null; items: { key: string; row: LabRow }[] }>();
  let champion: LabSummary["champion"] = null;
  let failed = 0;

  for (const d of done) {
    const top = new Map<string, LabRow>();
    const ok: LabRow[] = [];
    rowsIn.set(d.key, ok);
    for (const r of rows.get(d.key)!) {
      if (r.e) { failed++; continue; }
      ok.push(r);
      byKey.set(rowKey(r.s, d.key, r.f), r);
      const gk = `${r.s}|${r.f}`;
      const g = groups.get(gk);
      if (g) g.items.push({ key: d.key, row: r });
      else groups.set(gk, { s: r.s, f: r.f, items: [{ key: d.key, row: r }] });
      const cur = top.get(r.s);
      if (!cur || r.ret > cur.ret) top.set(r.s, r);
      if (!champion || r.ret > champion.row.ret) champion = { row: r, key: d.key };
    }
    bestIn.set(d.key, [...top.values()].sort((a, b) => b.ret - a.ret));
  }

  const avg = (items: { row: LabRow }[], f: (r: LabRow) => number) => items.reduce((a, x) => a + f(x.row), 0) / items.length;
  const ret = (r: LabRow) => r.ret;
  const perStrategy: StrategyStat[] = [];
  for (const s of run.strategies) {
    const base = groups.get(`${s}|null`);
    if (!base) continue;
    // A filter must have run on at least half of the datasets to be shown as the strategy's best setup
    let top = base;
    for (const g of groups.values()) {
      if (g.s === s && g.f && g.items.length * 2 >= done.length && avg(g.items, ret) > avg(top.items, ret)) top = g;
    }
    const keys = new Set(top.items.map((x) => x.key));
    const baseOn = base.items.filter((x) => keys.has(x.key));
    const worst = top.items.reduce((a, x) => (x.row.ret < a.row.ret ? x : a));
    const best = top.items.reduce((a, x) => (x.row.ret > a.row.ret ? x : a));
    perStrategy.push({
      s, f: top.f, avg: avg(top.items, ret), base: baseOn.length ? avg(baseOn, ret) : avg(base.items, ret),
      n: top.items.length, profitable: top.items.filter((x) => x.row.ret > 0).length, beatHold: top.items.filter((x) => x.row.ret > x.row.hold).length,
      worst: { key: worst.key, ret: worst.row.ret }, best: { key: best.key, ret: best.row.ret },
      trades: Math.round(avg(top.items, (r) => r.n)), dd: avg(top.items, (r) => r.dd), win: avg(top.items, (r) => r.win),
    });
  }

  const filters: FilterStat[] = [];
  const byFilter = new Map<string, { n: number; improved: number; delta: number; sum: number; unknown: number; best: FilterStat["best"] }>();
  for (const g of groups.values()) {
    if (!g.f) continue;
    let st = byFilter.get(g.f);
    if (!st) { st = { n: 0, improved: 0, delta: 0, sum: 0, unknown: 0, best: null }; byFilter.set(g.f, st); }
    for (const { key, row } of g.items) {
      const b = byKey.get(rowKey(row.s, key, null));
      if (!b) continue;
      st.n++;
      st.sum += row.ret;
      st.delta += row.ret - b.ret;
      st.unknown += row.u ?? 0;
      if (row.ret > b.ret) st.improved++;
      if (!st.best || row.ret > st.best.row.ret) st.best = { row, key };
    }
  }
  for (const [f, st] of byFilter) if (st.n) filters.push({ f, n: st.n, improved: st.improved, delta: st.delta / st.n, avg: st.sum / st.n, best: st.best, unknown: st.unknown / st.n });
  filters.sort((a, b) => b.delta - a.delta);

  return { done, byKey, bestIn, rowsIn, perStrategy, filters, champion, failed };
}

export type StrategySort = "avg" | "worst" | "profitable" | "win" | "dd" | "trades";

export const STRATEGY_SORTS: { value: StrategySort; label: string }[] = [
  { value: "avg", label: "กำไรเฉลี่ย" },
  { value: "profitable", label: "จำนวนชุดที่กำไร" },
  { value: "worst", label: "ชุดที่แย่สุด (เสียน้อยสุด)" },
  { value: "win", label: "อัตราชนะ" },
  { value: "dd", label: "Drawdown ต่ำ" },
  { value: "trades", label: "จำนวนเทรด" },
];

export function sortStrategies(list: StrategyStat[], by: StrategySort): StrategyStat[] {
  const v = (s: StrategyStat) =>
    by === "avg" ? s.avg : by === "worst" ? s.worst.ret : by === "profitable" ? s.profitable / s.n : by === "win" ? s.win : by === "trades" ? s.trades : -s.dd;
  return [...list].sort((a, b) => v(b) - v(a) || b.avg - a.avg);
}
