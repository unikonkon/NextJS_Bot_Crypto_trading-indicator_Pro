"use client";

import { useCallback, useMemo, useState } from "react";
import { BookmarkSimple, CaretDown, ChartLine, Warning } from "@phosphor-icons/react";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { INTERVAL_MINUTES, type Interval } from "@/lib/types/kline";
import { fmtDate, fmtPct, toneClass } from "../../lib/format";
import { datasetLabel } from "../lib/plan";
import { baseKey, rowKey, sortStrategies, STRATEGY_SORTS, type LabSummary, type StrategySort } from "../lib/results";
import type { LabDatasetState, LabRow, LabRun } from "../lib/store";
import { filterLabel, Heat, nameOf, useLabWords, type HeatCell } from "./parts";
import { refOf, setupText, type RowRef } from "../lib/setup";
import { PotView } from "./pot-view";
import { PartsNote, SetupChips, TopList, type RowActions, type SetupLabel } from "./top-list";
import { TuneView } from "./tune-view";

type View = "strategies" | "pot" | "top" | "matrix" | "filters" | "tune";
const PAGE = 20;

const fileName = (d: LabDatasetState) => d.key.replace(/\.csv$/, "");
const pf = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : "∞");

function RowLine({ r, setup }: { r: LabRow; setup: string }) {
  return (
    <span className="block truncate text-[10px] tabular-nums text-muted-foreground">
      {setup} · {r.n} ไม้ · ชนะ {r.win.toFixed(0)}% · PF {pf(r.pf)} · DD −{r.dd.toFixed(0)}% · ซื้อถือ {fmtPct(r.hold, 0)}
    </span>
  );
}

/**
 * Results of a run: by strategy, the ranking, by coin × timeframe, by filter, by the settings it tried. Picking a backtest shows its chart + summary (`act.onOpen`).
 * A run on a single dataset is a plain ranking — the views that compare datasets are left out.
 */
export function ResultsView({ run, sum, act, onSaveMany, onBot }: {
  run: LabRun; sum: LabSummary;
  /** Row actions: show the chart + summary of one backtest, save it, whether it is saved */
  act: RowActions;
  /** Save several backtests in one go (every dataset of one indicator) */
  onSaveMany: (refs: RowRef[]) => void;
  /** Trade several coins of one indicator with the bot */
  onBot?: (refs: RowRef[], pot: { ret: number; dd: number; hold: number }) => void;
}) {
  const onOpen = act.onOpen;
  const w = useLabWords();
  const show = w.symbol;
  const single = run.datasets.length === 1;
  // One dataset → a plain ranking; one strategy on many datasets → the coin × timeframe grid says the most
  const [view, setView] = useState<View>(single ? "top" : run.strategies.length === 1 ? (run.pot ? "pot" : "matrix") : "strategies");
  const [sort, setSort] = useState<StrategySort>("avg");
  const [expanded, setExpanded] = useState<string | null>(null);
  const oneStrategy = run.strategies.length === 1;
  const [matrixOf, setMatrixOf] = useState(oneStrategy ? run.strategies[0] : "best");
  const [cell, setCell] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE);

  // Coins (or files) down, timeframes across
  const grid = useMemo(() => {
    const seen = new Set<string>();
    const clash = run.datasets.some((d) => { const k = `${d.symbol}|${d.interval}`; const dup = seen.has(k); seen.add(k); return dup || !d.symbol; });
    const rowOf = (d: LabDatasetState) => (clash ? fileName(d) : show(d.symbol));
    const colOf = (d: LabDatasetState) => (clash ? "" : d.interval);
    const minutes = (c: string) => INTERVAL_MINUTES[c as Interval] ?? 0;
    return {
      rows: [...new Set(run.datasets.map(rowOf))],
      cols: [...new Set(run.datasets.map(colOf))].sort((a, b) => minutes(a) - minutes(b)),
      at: new Map(run.datasets.map((d) => [`${rowOf(d)}|${colOf(d)}`, d])),
    };
  }, [run.datasets, show]);
  const labels = useMemo(() => new Map(run.datasets.map((d) => [d.key, d.symbol ? `${show(d.symbol)} ${d.interval}`.trim() : datasetLabel(d)])), [run.datasets, show]);
  const label = (key: string) => labels.get(key) ?? key;

  const strategies = useMemo(() => sortStrategies(sum.perStrategy, sort), [sum.perStrategy, sort]);
  const allGreen = sum.perStrategy.filter((s) => s.profitable === s.n).length;
  const allBeat = sum.perStrategy.filter((s) => s.beatHold === s.n).length;
  // Buy & hold of the one dataset (each strategy starts after its own warm-up, so take the middle one)
  const hold = useMemo(() => {
    if (!single || !sum.done.length) return null;
    const v = (sum.rowsIn.get(sum.done[0].key) ?? []).filter((r) => !r.f).map((r) => r.hold).sort((a, b) => a - b);
    return v.length ? v[v.length >> 1] : null;
  }, [single, sum]);
  const hasFilters = sum.filters.length > 0;
  const tuned = sum.tune.length > 0 || sum.stops.length > 0;
  const fallback: View = single ? "top" : "strategies";
  const activeView: View = (view === "filters" && !hasFilters) || (view === "tune" && !tuned) || (single && (view === "strategies" || view === "matrix")) || (view === "pot" && !run.pot) ? fallback : view;
  const labelOf = useCallback<SetupLabel>((r, key) => setupText(run, r, key), [run]);
  /** A row's setup in one line: its filter, parameters and stops — or that it ran as it was set */
  const setupLine = (r: LabRow, key: string) => {
    const t = labelOf(r, key);
    return [r.f && `กรอง ${filterLabel(r.f)}`, t.params, t.stops].filter(Boolean).join(" · ") || (tuned ? "ค่าที่ตั้งไว้" : "ไม่กรอง");
  };
  const doneKeys = useMemo(() => sum.done.map((d) => d.key), [sum.done]);
  const tabs = 1 + (single ? 0 : 2) + (run.pot ? 1 : 0) + (hasFilters ? 1 : 0) + (tuned ? 1 : 0);
  const splitAt = sum.done.find((d) => d.split)?.split;

  const cellOf = (r: string, c: string, value: (d: LabDatasetState) => HeatCell): HeatCell => {
    const d = grid.at.get(`${r}|${c}`);
    if (!d) return null;
    if (d.status === "error") return { wait: "ผิดพลาด" };
    if (!sum.bestIn.has(d.key)) return { wait: "รอ…" };
    return value(d);
  };
  const cellData = cell ? grid.at.get(cell) : undefined;
  const cellRows = cellData ? sum.bestIn.get(cellData.key) ?? null : null;

  return (
    <>
      <div className="grid grid-cols-2 gap-px border bg-border text-center sm:grid-cols-4">
        <div className="bg-card px-2 py-2">
          <p className="text-[10px] text-muted-foreground">{single ? "ข้อมูลที่ทดสอบ" : "ชุดข้อมูลที่เสร็จ"}</p>
          <p className="truncate text-sm font-semibold tabular-nums">{single ? label(run.datasets[0].key) : `${sum.done.length}/${run.datasets.length}`}</p>
          {single && sum.done[0]?.loaded && <p className="text-[10px] tabular-nums text-muted-foreground">{sum.done[0].loaded.bars.toLocaleString()} แท่ง</p>}
        </div>
        <div className="bg-card px-2 py-2">
          <p className="text-[10px] text-muted-foreground">{single ? "มีกำไร" : "กำไรทุกชุดข้อมูล"}</p>
          <p className="text-sm font-semibold tabular-nums">{allGreen}/{sum.perStrategy.length} กลยุทธ์</p>
          {sum.parts && <p className="text-[10px] tabular-nums text-muted-foreground">ช่วงตรวจยังกำไร <b className={sum.passed > 0 ? "text-up" : "text-down"}>{sum.passed}/{sum.perStrategy.length}</b></p>}
        </div>
        <div className="bg-card px-2 py-2">
          <p className="text-[10px] text-muted-foreground">{single ? "ชนะซื้อถือ" : "ชนะซื้อถือทุกชุด"}</p>
          <p className="text-sm font-semibold tabular-nums">{allBeat}/{sum.perStrategy.length} กลยุทธ์</p>
          {hold !== null && <p className="text-[10px] tabular-nums text-muted-foreground">ซื้อถือ <span className={toneClass(hold)}>{fmtPct(hold, 1)}</span></p>}
        </div>
        <div className="min-w-0 bg-card px-2 py-2">
          <p className="text-[10px] text-muted-foreground">{single ? "กำไรสูงสุด" : "ครั้งที่กำไรสูงสุด"}</p>
          <p className={cn("truncate text-sm font-semibold tabular-nums", toneClass(sum.champion?.row.ret ?? 0))}>
            {sum.champion ? `${fmtPct(sum.champion.row.ret, 0)}${single ? "" : ` ${label(sum.champion.key)}`}` : "—"}
          </p>
          {sum.champion && <p className="truncate text-[10px] text-muted-foreground">{nameOf(sum.champion.row.s)}</p>}
        </div>
      </div>
      {sum.failed > 0 && <p className="text-[10px] text-warn">{sum.failed.toLocaleString()} รอบรันไม่ได้ (ส่วนมากข้อมูลสั้นกว่าช่วงอุ่นเครื่องของ indicator) — ไม่นับในค่าเฉลี่ย</p>}

      {sum.parts && (
        <p className="border-l-2 border-primary/50 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
          รอบนี้หาการตั้งค่า: <b className="text-foreground">ช่วงหาค่า</b> = {Math.round((run.split ?? 0.7) * 100)}% แรกของแต่ละชุดข้อมูล{single && splitAt && ` (ถึง ${fmtDate(splitAt.time, true)})`} ใช้เลือกการตั้งค่าที่ดีที่สุด ·
          {" "}<b className="text-foreground">ช่วงตรวจ</b> = ส่วนที่เหลือ ไม่ได้ใช้เลือก จึงบอกได้ว่าค่านั้นยังได้ผลกับข้อมูลที่ไม่เคยเห็นไหม · ตัวเลขใหญ่ทางขวา = ทั้งช่วง (ตรงกับกราฟเมื่อแตะดู)
        </p>
      )}

      {(!single || hasFilters || tuned) && (
        <Segmented<View> value={activeView} onChange={setView} options={[
          ...(single ? [] : [{ value: "strategies" as const, label: "กลยุทธ์" }]),
          ...(run.pot ? [{ value: "pot" as const, label: "แบ่งเงิน" }] : []),
          { value: "top", label: "อันดับ" },
          // Five tabs or more on a phone: the long label without its spaces
          ...(single ? [] : [{ value: "matrix" as const, label: tabs > 5 ? w.unit : tabs > 4 ? `${w.unit}×TF` : `${w.unit} × TF` }]),
          ...(hasFilters ? [{ value: "filters" as const, label: "ตัวกรอง" }] : []),
          ...(tuned ? [{ value: "tune" as const, label: "ค่าที่ลอง" }] : []),
        ]} />
      )}

      {activeView === "strategies" && (
        <section className="border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
            <p className="min-w-0 flex-1 text-[10px] leading-snug text-muted-foreground">
              ค่าเฉลี่ยของทุกชุดข้อมูล{tuned ? " · แต่ละกลยุทธ์แสดงการตั้งค่าที่ดีที่สุดในช่วงหาค่า" : hasFilters && " · แต่ละกลยุทธ์แสดงการตั้งค่าที่ดีที่สุด (กรองหรือไม่กรอง)"} · แตะแถวเพื่อดูราย{w.unit} / TF
            </p>
            <select value={sort} onChange={(e) => setSort(e.target.value as StrategySort)} aria-label="เรียงตาม"
              className="h-8 border bg-background px-2 text-[11px] outline-none focus:border-ring">
              {STRATEGY_SORTS.filter((s) => !s.parts || sum.parts).map((s) => <option key={s.value} value={s.value}>เรียงตาม: {s.label}</option>)}
            </select>
          </div>
          <ul className="divide-y">
            {strategies.slice(0, limit).map((s, i) => {
              const isOpen = expanded === s.s;
              const rowAt = (d: LabDatasetState) => sum.byKey.get(rowKey(s.s, d.key, s.f, s.p, s.x)) ?? sum.byKey.get(baseKey(s.s, d.key));
              const changed = !!s.f || s.p > 0 || s.x > 0;
              const text = labelOf(s, null);
              return (
                <li key={s.s}>
                  <button type="button" aria-expanded={isOpen} onClick={() => setExpanded(isOpen ? null : s.s)}
                    className={cn("flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-muted/40", isOpen && "bg-muted/40")}>
                    <span className={cn("w-5 shrink-0 text-center text-[11px] tabular-nums", i < 3 ? "font-bold" : "text-muted-foreground")}>{i + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold">{nameOf(s.s)}</span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10px] tabular-nums text-muted-foreground">
                        {changed && !tuned && <span className="bg-primary/15 px-1 text-primary">กรอง {filterLabel(s.f!)} <span className={toneClass(s.avg - s.base)}>{fmtPct(s.avg - s.base, 0)}</span></span>}
                        {tuned && <SetupChips f={s.f} params={text.params} stops={text.stops} showFilter={hasFilters} tuned />}
                        {tuned && changed && <span className={toneClass(s.avg - s.base)}>{fmtPct(s.avg - s.base, 0)} จากค่าที่ตั้งไว้</span>}
                        {s.train !== undefined && s.test !== undefined && <PartsNote train={s.train} test={s.test} />}
                        <span>กำไร <b className={s.profitable === s.n ? "text-up" : s.profitable === 0 ? "text-down" : "text-foreground"}>{s.profitable}/{s.n}</b> ชุด</span>
                        {s.n > 1 && <span>แย่สุด <span className={toneClass(s.worst.ret)}>{fmtPct(s.worst.ret, 0)}</span> {label(s.worst.key)}</span>}
                        <span>DD −{s.dd.toFixed(0)}%</span>
                        <span className="hidden sm:inline">~{s.trades} ไม้/ชุด · ชนะซื้อถือ {s.beatHold}/{s.n}</span>
                      </span>
                    </span>
                    <span className={cn("shrink-0 text-sm font-bold tabular-nums", toneClass(s.avg))}>{fmtPct(s.avg, 1)}</span>
                    <CaretDown size={12} className={cn("shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-180")} />
                  </button>
                  {isOpen && (
                    <div className="space-y-2 bg-muted/20 px-3 pb-3 pt-2">
                      <Heat rows={grid.rows} cols={grid.cols}
                        cell={(r, c) => cellOf(r, c, (d) => { const row = rowAt(d); return row ? { ret: row.ret, note: `${row.n} ไม้${!changed || row.f || row.p || row.x ? "" : tuned ? " · ค่าที่ตั้งไว้" : " · ไม่กรอง"}` } : null; })}
                        onPick={(r, c) => { const d = grid.at.get(`${r}|${c}`); const row = d && rowAt(d); if (d && row) onOpen(refOf(row, d.key)); }} />
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                        <p className="flex min-w-0 flex-1 basis-48 items-center gap-1 text-[10px] text-muted-foreground"><ChartLine size={12} className="shrink-0" /> แตะช่องเพื่อดูกราฟ + สรุปของ{w.unit} / timeframe นั้น</p>
                        {(() => {
                          const refs = sum.done.flatMap((d) => { const row = rowAt(d); return row ? [refOf(row, d.key)] : []; });
                          const saved = refs.filter((x) => act.isSaved(x)).length;
                          return (
                            <button type="button" disabled={act.busy || refs.length === 0} onClick={() => onSaveMany(refs)}
                              title={`บันทึกผลของ indicator นี้ทุก${w.unit} / timeframe ของรอบนี้ ไปที่ “ที่บันทึกไว้”`}
                              className="inline-flex h-8 shrink-0 items-center gap-1.5 border px-2.5 text-[11px] font-medium text-muted-foreground hover:border-primary hover:text-foreground disabled:opacity-40">
                              <BookmarkSimple size={13} weight={saved === refs.length && refs.length > 0 ? "fill" : "regular"} className={saved > 0 ? "text-primary" : undefined} />
                              บันทึกทุกผลของ {nameOf(s.s)} ({refs.length} ชุด{saved > 0 ? ` · บันทึกแล้ว ${saved}` : ""})
                            </button>
                          );
                        })()}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {strategies.length > limit && (
            <button type="button" onClick={() => setLimit((n) => n + PAGE)} className="h-10 w-full border-t text-[11px] text-muted-foreground hover:text-foreground">
              ดูเพิ่ม ({strategies.length - limit} กลยุทธ์)
            </button>
          )}
        </section>
      )}

      {activeView === "pot" && <PotView run={run} done={doneKeys} onOpen={onOpen} onBot={onBot} />}

      {activeView === "top" && <TopList sum={sum} act={act} labelOf={labelOf} />}

      {activeView === "tune" && <TuneView run={run} sum={sum} act={act} labelOf={labelOf} />}

      {activeView === "matrix" && (
        <section className="space-y-3 border bg-card p-3">
          {oneStrategy && <p className="text-[11px] font-medium">{nameOf(run.strategies[0])} <span className="font-normal text-muted-foreground">· แตะช่องเพื่อดูกราฟ + สรุปของ{w.unit} / timeframe นั้น</span></p>}
          <label className={cn("flex items-center gap-2 text-[11px]", oneStrategy && "hidden")}>
            <span className="shrink-0 text-muted-foreground">แสดง</span>
            <select value={matrixOf} onChange={(e) => setMatrixOf(e.target.value)} className="h-8 min-w-0 flex-1 border bg-background px-2 text-[11px] outline-none focus:border-ring">
              <option value="best">กลยุทธ์ที่ดีที่สุดของแต่ละช่อง</option>
              {strategies.map((s) => <option key={s.s} value={s.s}>{nameOf(s.s)}</option>)}
            </select>
          </label>
          <Heat rows={grid.rows} cols={grid.cols} picked={oneStrategy ? null : cell}
            onPick={(r, c) => {
              // One strategy: there is nothing to rank inside a cell — go straight to its chart
              const d = grid.at.get(`${r}|${c}`);
              const row = oneStrategy && d ? sum.bestIn.get(d.key)?.[0] : null;
              if (d && row) onOpen(refOf(row, d.key));
              else setCell(`${r}|${c}`);
            }}
            cell={(r, c) => cellOf(r, c, (d) => {
              const list = sum.bestIn.get(d.key) ?? [];
              const row = matrixOf === "best" ? list[0] : list.find((x) => x.s === matrixOf);
              return row ? { ret: row.ret, note: matrixOf === "best" ? nameOf(row.s) : setupLine(row, d.key) } : null;
            })} />
          {cellData && cellRows ? (
            <div className="border">
              <p className="border-b bg-muted/40 px-3 py-1.5 text-[11px] font-semibold">
                อันดับใน {label(cellData.key)}
                {cellData.loaded && <span className="ml-2 font-normal tabular-nums text-muted-foreground">{cellData.loaded.bars.toLocaleString()} แท่ง</span>}
              </p>
              <ul className="divide-y">
                {cellRows.slice(0, 10).map((r, i) => (
                  <li key={r.s} className="flex items-center gap-2.5 px-3 py-1.5">
                    <span className="w-4 shrink-0 text-center text-[10px] tabular-nums text-muted-foreground">{i + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[11px] font-medium">{nameOf(r.s)}</span>
                      <RowLine r={r} setup={setupLine(r, cellData.key)} />
                    </span>
                    <span className={cn("shrink-0 text-xs font-semibold tabular-nums", toneClass(r.ret))}>{fmtPct(r.ret, 1)}</span>
                    <button type="button" onClick={() => onOpen(refOf(r, cellData.key))} className="h-7 shrink-0 border px-2 text-[10px] text-muted-foreground hover:text-foreground">ดูกราฟ</button>
                  </li>
                ))}
              </ul>
            </div>
          ) : !oneStrategy && (
            <p className="text-[10px] text-muted-foreground">แตะช่องเพื่อดูอันดับกลยุทธ์ของ{w.unit} + timeframe นั้น</p>
          )}
        </section>
      )}

      {activeView === "filters" && (
        <section className="border bg-card">
          <p className="border-b px-3 py-2 text-[10px] leading-snug text-muted-foreground">
            ตัวเลขขวา = กำไรที่เปลี่ยนไปเมื่อใส่ตัวกรอง เทียบกับไม่กรองของกลยุทธ์เดียวกันบนชุดข้อมูลเดียวกัน (เฉลี่ยทุกคู่) ·
            กด <ChartLine size={11} className="inline align-[-2px]" /> เพื่อดูกราฟของคู่ที่ดีที่สุดของตัวกรองนั้น
          </p>
          <ul className="divide-y">
            {sum.filters.map((f, i) => (
              <li key={f.f} className="flex items-center gap-2.5 px-3 py-2">
                <span className={cn("w-5 shrink-0 self-start pt-0.5 text-center text-[11px] tabular-nums", i < 3 ? "font-bold" : "text-muted-foreground")}>{i + 1}</span>
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="block truncate text-xs font-medium">{filterLabel(f.f)}</span>
                  <span className="block text-[10px] tabular-nums text-muted-foreground">
                    ดีขึ้น {f.improved.toLocaleString()}/{f.n.toLocaleString()} คู่ · กำไรเฉลี่ยเมื่อกรอง <span className={toneClass(f.avg)}>{fmtPct(f.avg, 1)}</span>
                  </span>
                  {f.best && f.n > 1 && (
                    <span className="block truncate text-[10px] tabular-nums text-muted-foreground">
                      ดีสุด: {nameOf(f.best.row.s)}{!single && ` · ${label(f.best.key)}`} <span className={toneClass(f.best.row.ret)}>{fmtPct(f.best.row.ret, 1)}</span>
                    </span>
                  )}
                  {f.unknown > 0.2 && (
                    <span className="flex items-start gap-1 text-[10px] leading-snug text-warn">
                      <Warning size={11} className="shrink-0" /> ไม่มีทิศ {Math.round(f.unknown * 100)}% ของช่วง — ช่วงนั้นไม่เปิดไม้ (ตัวกรองยังไม่มีสัญญาณ หรือข้อมูล timeframe ใหญ่ไม่พอ)
                    </span>
                  )}
                </span>
                <span className={cn("w-16 shrink-0 text-right text-sm font-bold tabular-nums", toneClass(f.delta))}>{fmtPct(f.delta, 1)}</span>
                {f.best && (
                  <button type="button" onClick={() => onOpen(refOf(f.best!.row, f.best!.key))} title="ดูกราฟ + สรุปของคู่ที่ดีที่สุดของตัวกรองนี้"
                    aria-label={`ดูกราฟของ ${nameOf(f.best.row.s)} กรอง ${filterLabel(f.f)}`}
                    className="grid size-8 shrink-0 place-items-center border text-muted-foreground hover:border-primary hover:text-foreground"><ChartLine size={14} /></button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
