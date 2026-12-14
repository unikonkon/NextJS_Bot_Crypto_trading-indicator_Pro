"use client";

import { useMemo, useState } from "react";
import { BookmarkSimple, ChartLine, Funnel, SlidersHorizontal, Target, TrendDown, TrendUp, Warning } from "@phosphor-icons/react";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { getIndicator, sourceOf } from "@/lib/engine/registry";
import { INTERVAL_MINUTES, type Interval } from "@/lib/types/kline";
import { fmtPct, toneClass } from "../../lib/format";
import { Sparkline } from "../../ui/equity-chart";
import { SourceBadge } from "../../ui/indicator-picker";
import { baseKey, rowKey, type LabSummary } from "../lib/results";
import { refOf, type RowRef } from "../lib/setup";
import { isBase, type LabDatasetState, type LabRow } from "../lib/store";
import { filterLabel, nameOf, useLabWords } from "./parts";

/** One line of the ranking: a strategy on one coin + timeframe, or its average over the coins of a timeframe */
interface Entry {
  id: string;
  s: string;
  f: string | null;
  p: number;
  x: number;
  tf: string;
  ret: number;
  /** Return on the part the settings were chosen on / the part that checks them (runs that look for settings) */
  train: number | null;
  test: number | null;
  trades: number;
  win: number;
  pf: number;
  dd: number;
  sharpe: number;
  /** Set for a single backtest (it can be opened on the chart) */
  ref: RowRef | null;
  /** Dataset whose stop set names the setup (a "%" set has other numbers on every dataset) */
  labelKey: string | null;
  coin: string;
  /** Single backtest: its row, and the return of the same strategy as it was set (no filter, settings untouched) on the same data */
  row: LabRow | null;
  base: number | null;
  /** Averages: coins it ran on / with a profit, and the worst of them */
  n: number;
  profitable: number;
  worst: { coin: string; ret: number } | null;
}

type TfMode = "all" | "split";
type CoinMode = "each" | "avg";
type SetupMode = "best" | "pairs";
type SortKey = "return" | "train" | "test" | "winRate" | "pf" | "dd" | "sharpe" | "trades";

const SORTS: { value: SortKey; label: string; parts?: boolean }[] = [
  { value: "train", label: "กำไรช่วงหาค่า", parts: true },
  { value: "test", label: "กำไรช่วงตรวจ", parts: true },
  { value: "return", label: "กำไร" },
  { value: "winRate", label: "อัตราชนะ" },
  { value: "pf", label: "Profit Factor" },
  { value: "dd", label: "Drawdown ต่ำ" },
  { value: "sharpe", label: "Sharpe" },
  { value: "trades", label: "จำนวนเทรด" },
];
const PAGE = 20;
const SECTION = 10;

const tfOf = (d: LabDatasetState) => d.interval || "—";
const coinOf = (d: LabDatasetState, show: (symbol: string) => string) => (d.symbol ? show(d.symbol) : d.key.replace(/\.csv$/, ""));
const minutes = (tf: string) => INTERVAL_MINUTES[tf as Interval] ?? Number.MAX_SAFE_INTEGER;
const pfText = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : "∞");

function sortValue(e: Entry, k: SortKey): number {
  switch (k) {
    case "return": return e.ret;
    case "train": return e.train ?? e.ret;
    case "test": return e.test ?? -Infinity;
    case "winRate": return e.win;
    case "pf": return Number.isFinite(e.pf) ? e.pf : 1e9;
    case "dd": return -e.dd;
    case "sharpe": return e.sharpe;
    case "trades": return e.trades;
  }
}

/** What a row can do: show its chart + summary, be saved to /saved */
export interface RowActions {
  onOpen: (ref: RowRef) => void;
  onSave: (ref: RowRef) => void;
  isSaved: (ref: RowRef) => boolean;
  /** A save is in progress */
  busy: boolean;
}

/** In words, what a row ran with besides its filter ("" = as it was set) */
export type SetupLabel = (r: Pick<LabRow, "s" | "p" | "x">, datasetKey: string | null) => { params: string; stops: string };

/** "found on … → checked on …": the return on the part the settings were chosen on, and on the part they were not */
export function PartsNote({ train, test }: { train: number; test: number }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1">
      <span>หาค่า <span className={toneClass(train)}>{fmtPct(train, 0)}</span></span>
      <span aria-hidden>→</span>
      <span>ตรวจ <b className={toneClass(test)}>{fmtPct(test, 0)}</b></span>
      {train > 0 && test <= 0 && <span className="inline-flex items-center gap-0.5 text-warn"><Warning size={10} /> ดีเฉพาะช่วงหาค่า</span>}
    </span>
  );
}

/** Chips naming a setup: its filter, its parameters, its stops */
export function SetupChips({ f, params, stops, showFilter, tuned }: { f: string | null; params: string; stops: string; showFilter: boolean; tuned: boolean }) {
  const plain = !f && !params && !stops;
  return (
    <>
      {f && (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1 border border-primary/40 px-1 text-primary">
          <Funnel size={9} className="shrink-0" /><span className="truncate">{filterLabel(f)}</span>
        </span>
      )}
      {params && (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1 border border-primary/40 px-1 text-primary" title={params}>
          <SlidersHorizontal size={9} className="shrink-0" /><span className="truncate">{params}</span>
        </span>
      )}
      {stops && (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1 border border-primary/40 px-1 text-primary">
          <Target size={9} className="shrink-0" /><span className="truncate">{stops}</span>
        </span>
      )}
      {plain && <span className="shrink-0 border px-1">{tuned ? "ค่าที่ตั้งไว้" : "ไม่กรอง"}</span>}
      {!plain && !f && showFilter && <span className="shrink-0 border px-1">ไม่กรอง</span>}
    </>
  );
}

function Line({ e, rank, showTf, showCoin, showSetup, showFilter, tuned, labelOf, act }: {
  e: Entry; rank: number; showTf: boolean; showCoin: boolean;
  /** The run has more than one setup per strategy (filters, parameter sets, stop sets) */
  showSetup: boolean; showFilter: boolean; tuned: boolean; labelOf: SetupLabel; act: RowActions;
}) {
  const def = getIndicator(e.s);
  const w = useLabWords();
  const r = e.row;
  const plain = !e.f && !e.p && !e.x;
  const delta = !plain && e.base !== null ? e.ret - e.base : null;
  const saved = !!e.ref && act.isSaved(e.ref);
  const text = showSetup ? labelOf(e, e.labelKey) : { params: "", stops: "" };
  const body = (
    <>
      <span className={cn("w-5 shrink-0 self-start pt-0.5 text-center text-[11px] tabular-nums", rank <= 3 ? "font-bold" : "text-muted-foreground")}>{rank}</span>
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="flex items-center gap-1.5">
          {def && <SourceBadge source={sourceOf(def)} />}
          <span className="truncate text-[11px] font-semibold">{nameOf(e.s)}</span>
          {showTf && <span className="shrink-0 bg-muted px-1 text-[10px] font-medium tabular-nums">{e.tf}</span>}
          {showCoin && e.coin && <span className="shrink-0 text-[10px] font-medium text-muted-foreground">{e.coin}</span>}
        </span>
        {showSetup && (
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] tabular-nums text-muted-foreground">
            <SetupChips f={e.f} params={text.params} stops={text.stops} showFilter={showFilter} tuned={tuned} />
            {delta !== null && <span className={cn("shrink-0", toneClass(delta))}>{fmtPct(delta, 1)} {tuned ? "จากค่าที่ตั้งไว้" : "จากไม่กรอง"}</span>}
          </span>
        )}
        {e.train !== null && e.test !== null && (
          <span className="block text-[10px] tabular-nums text-muted-foreground"><PartsNote train={e.train} test={e.test} /></span>
        )}
        <span className="flex flex-wrap gap-x-2 text-[10px] tabular-nums text-muted-foreground">
          {!r && (
            <span>เฉลี่ย {e.n} {w.unit} · กำไร <b className={e.profitable === e.n ? "text-up" : e.profitable === 0 ? "text-down" : "text-foreground"}>{e.profitable}/{e.n}</b></span>
          )}
          {!r && e.worst && e.n > 1 && <span>แย่สุด <span className={toneClass(e.worst.ret)}>{fmtPct(e.worst.ret, 0)}</span> {e.worst.coin}</span>}
          <span>ชนะ {e.win.toFixed(0)}%</span>
          <span>PF {pfText(e.pf)}</span>
          <span>DD −{e.dd.toFixed(0)}%</span>
          <span>{e.trades} เทรด</span>
          {r && r.longN > 0 && <span className="inline-flex items-center gap-0.5"><TrendUp size={10} className="text-up" /><span className={toneClass(r.longRet)}>{fmtPct(r.longRet, 0)}</span></span>}
          {r && r.shortN > 0 && <span className="inline-flex items-center gap-0.5"><TrendDown size={10} className="text-down" /><span className={toneClass(r.shortRet)}>{fmtPct(r.shortRet, 0)}</span></span>}
        </span>
      </span>
      {r?.sp && <span className="hidden shrink-0 sm:block"><Sparkline values={r.sp} width={64} height={20} /></span>}
      <span className={cn("w-16 shrink-0 text-right text-xs font-bold tabular-nums", toneClass(e.ret))}>{fmtPct(e.ret, 1)}</span>
    </>
  );
  if (!e.ref) return <li className="flex items-center gap-2.5 px-3 py-2">{body}</li>;
  const ref = e.ref;
  return (
    <li className="flex items-stretch">
      <button type="button" onClick={() => act.onOpen(ref)} title="ดูกราฟ จุดเข้า-ออก และสรุปของผลนี้"
        aria-label={`ดูกราฟของ ${nameOf(e.s)} ${e.coin} ${e.tf}`}
        className="flex min-w-0 flex-1 items-center gap-2.5 py-2 pl-3 pr-1 text-left hover:bg-muted/40">
        {body}
        <ChartLine size={14} className="shrink-0 text-muted-foreground" />
      </button>
      <button type="button" disabled={act.busy} onClick={() => act.onSave(ref)} aria-pressed={saved}
        title={saved ? "บันทึกไว้แล้ว — กดเพื่อบันทึกผลล่าสุดทับ" : "บันทึกผลนี้ไปที่ “ที่บันทึกไว้”"}
        aria-label={`${saved ? "บันทึกแล้ว" : "บันทึก"} ${nameOf(e.s)} ${e.coin} ${e.tf}`}
        className={cn("grid w-10 shrink-0 place-items-center border-l hover:bg-muted/40 disabled:opacity-40", saved ? "text-primary" : "text-muted-foreground hover:text-foreground")}>
        <BookmarkSimple size={15} weight={saved ? "fill" : "regular"} />
      </button>
    </li>
  );
}

/**
 * The ranking: every tested strategy, best first. One dataset → a plain ranking (what the chart page's ranking tab showed);
 * several → every timeframe in one list or one list per timeframe, each coin on its own or averaged over the coins.
 * With trend filters, parameter sets or stop sets: the best setup of each strategy, or every setup that ran.
 */
export function TopList({ sum, act, labelOf }: { sum: LabSummary; act: RowActions; labelOf: SetupLabel }) {
  const [tfMode, setTfMode] = useState<TfMode>("all");
  const [coinMode, setCoinMode] = useState<CoinMode>("each");
  // One strategy tested with several setups = "which one suits it" → list every one straight away
  const [setup, setSetup] = useState<SetupMode>(sum.perStrategy.length === 1 ? "pairs" : "best");
  // Settings are chosen on the first part of the data — the list starts in that order, the check part beside it
  const [sort, setSort] = useState<SortKey>(sum.parts ? "train" : "return");
  const [limit, setLimit] = useState(PAGE);
  const [more, setMore] = useState<Record<string, number>>({});
  const w = useLabWords();
  const show = w.symbol;

  const tfs = useMemo(() => [...new Set(sum.done.map(tfOf))].sort((a, b) => minutes(a) - minutes(b)), [sum.done]);
  const multiCoin = useMemo(() => new Set(sum.done.map((d) => coinOf(d, show))).size > 1, [sum.done, show]);
  const multiTf = tfs.length > 1;
  const hasFilters = sum.filters.length > 0;
  const tuned = sum.tune.length > 0 || sum.stops.length > 0;
  const hasSetups = hasFilters || tuned;
  const pairCount = useMemo(() => sum.done.reduce((n, d) => n + (sum.rowsIn.get(d.key)?.length ?? 0), 0), [sum]);
  const mode: CoinMode = multiCoin ? coinMode : "each";
  const tfView: TfMode = multiTf ? tfMode : "all";
  const pairs = hasSetups && mode === "each" && setup === "pairs";

  const entries = useMemo(() => {
    const out: Entry[] = [];
    if (mode === "each") {
      for (const d of sum.done) {
        for (const r of (pairs ? sum.rowsIn : sum.bestIn).get(d.key) ?? []) {
          out.push({
            id: rowKey(r.s, d.key, r.f, r.p, r.x), s: r.s, f: r.f, p: r.p ?? 0, x: r.x ?? 0, tf: tfOf(d),
            ret: r.ret, train: r.a?.ret ?? null, test: r.b?.ret ?? null, trades: r.n, win: r.win, pf: r.pf, dd: r.dd, sharpe: r.sharpe,
            ref: refOf(r, d.key), labelKey: d.key, coin: coinOf(d, show), row: r, base: isBase(r) ? null : sum.byKey.get(baseKey(r.s, d.key))?.ret ?? null,
            n: 1, profitable: r.ret > 0 ? 1 : 0, worst: null,
          });
        }
      }
    } else {
      // One setup per strategy (the one the "strategies" view shows), averaged over the coins of each timeframe
      for (const tf of tfs) {
        const sets = sum.done.filter((d) => tfOf(d) === tf);
        for (const st of sum.perStrategy) {
          const got = sets
            .map((d) => ({ d, r: sum.byKey.get(rowKey(st.s, d.key, st.f, st.p, st.x)) ?? sum.byKey.get(baseKey(st.s, d.key)) }))
            .filter((x): x is { d: LabDatasetState; r: LabRow } => !!x.r);
          if (!got.length) continue;
          const avg = (f: (r: LabRow) => number) => got.reduce((a, x) => a + f(x.r), 0) / got.length;
          const finite = got.filter((x) => Number.isFinite(x.r.pf));
          const worst = got.reduce((a, x) => (x.r.ret < a.r.ret ? x : a));
          const split = got.every((x) => x.r.a && x.r.b);
          out.push({
            id: `${st.s}|${tf}`, s: st.s, f: st.f, p: st.p, x: st.x, tf, ret: avg((r) => r.ret),
            train: split ? avg((r) => r.a!.ret) : null, test: split ? avg((r) => r.b!.ret) : null,
            trades: Math.round(avg((r) => r.n)), win: avg((r) => r.win),
            pf: finite.length ? finite.reduce((a, x) => a + x.r.pf, 0) / finite.length : Infinity, dd: avg((r) => r.dd), sharpe: avg((r) => r.sharpe),
            ref: null, labelKey: got[0].d.key, coin: "", row: null, base: null,
            n: got.length, profitable: got.filter((x) => x.r.ret > 0).length, worst: { coin: coinOf(worst.d, show), ret: worst.r.ret },
          });
        }
      }
    }
    return out.sort((a, b) => sortValue(b, sort) - sortValue(a, sort) || b.ret - a.ret);
  }, [sum, tfs, mode, pairs, sort, show]);

  const byTf = useMemo(() => tfs.map((tf) => ({ tf, list: entries.filter((e) => e.tf === tf) })), [tfs, entries]);
  const reset = () => { setLimit(PAGE); setMore({}); };

  return (
    <section className="space-y-3">
      <div className="space-y-2 border bg-card p-3">
        {(multiTf || multiCoin || hasSetups) && (
          <div className="grid gap-2 sm:grid-cols-2">
            {multiTf && (
              <Segmented<TfMode> size="sm" aria-label="Timeframe" value={tfMode} onChange={(v) => { setTfMode(v); reset(); }}
                options={[{ value: "all", label: `รวมทุก timeframe (${tfs.length})` }, { value: "split", label: "แยกตาม timeframe" }]} />
            )}
            {multiCoin && (
              <Segmented<CoinMode> size="sm" aria-label={w.unit} value={coinMode} onChange={(v) => { setCoinMode(v); reset(); }}
                options={[{ value: "each", label: `แยกแต่ละ${w.unit}` }, { value: "avg", label: `เฉลี่ยทุก${w.unit}` }]} />
            )}
            {hasSetups && mode === "each" && (
              <Segmented<SetupMode> size="sm" aria-label="การตั้งค่าที่แสดง" value={setup} onChange={(v) => { setSetup(v); reset(); }}
                options={[{ value: "best", label: "ดีสุดต่อกลยุทธ์" }, { value: "pairs", label: `${tuned ? "ทุกแบบ" : "ทุกคู่"} ${pairCount.toLocaleString()}` }]} />
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 basis-56 text-[10px] leading-snug text-muted-foreground">
            {mode === "avg"
              ? `1 แถว = กลยุทธ์ 1 ตัวใน timeframe นั้น เฉลี่ยทุก${w.unit}ที่ทดสอบ`
              : pairs
                ? tuned ? "1 แถว = กลยุทธ์กับการตั้งค่า 1 แบบ (ชุดค่า · SL/TP · ตัวกรอง) บนชุดข้อมูลเดียว" : "1 แถว = กลยุทธ์ + ตัวกรอง 1 คู่ (รวมแบบไม่กรอง) บนชุดข้อมูลเดียว"
                : `1 แถว = กลยุทธ์ 1 ตัวบนชุดข้อมูลเดียว${tuned ? " ด้วยการตั้งค่าที่ดีที่สุดในช่วงหาค่า" : hasFilters ? " ด้วยการตั้งค่าที่กำไรสูงสุด (กรองหรือไม่กรอง)" : ""}`}
            {mode === "each" && <> · แตะแถวเพื่อดูกราฟ + สรุป · <BookmarkSimple size={11} className="inline align-[-2px]" /> บันทึกผลนั้น</>}
          </p>
          <select value={sort} onChange={(e) => { setSort(e.target.value as SortKey); reset(); }} aria-label="เรียงตาม"
            className="h-8 shrink-0 border bg-background px-2 text-[11px] outline-none focus:border-ring">
            {SORTS.filter((s) => !s.parts || sum.parts).map((s) => <option key={s.value} value={s.value}>เรียงตาม: {s.label}</option>)}
          </select>
        </div>
      </div>

      {tfView === "all" ? (
        <div className="border bg-card">
          <ol className="divide-y">
            {entries.slice(0, limit).map((e, i) => <Line key={e.id} e={e} rank={i + 1} showTf={multiTf} showCoin={multiCoin} showSetup={hasSetups} showFilter={hasFilters} tuned={tuned} labelOf={labelOf} act={act} />)}
          </ol>
          {entries.length > limit && (
            <button type="button" onClick={() => setLimit((n) => n + PAGE)} className="h-10 w-full border-t text-[11px] text-muted-foreground hover:text-foreground">
              ดูเพิ่ม (เหลือ {(entries.length - limit).toLocaleString()} แถว)
            </button>
          )}
        </div>
      ) : (
        <div className={cn("grid gap-3", byTf.length > 1 && "xl:grid-cols-2")}>
          {byTf.map(({ tf, list }) => {
            const shown = more[tf] ?? SECTION;
            const top = list.reduce<number | null>((m, e) => (m === null || e.ret > m ? e.ret : m), null);
            return (
              <div key={tf} className="self-start border bg-card">
                <p className="flex items-baseline gap-2 border-b bg-muted/40 px-3 py-1.5 text-[11px]">
                  <b className="text-xs tabular-nums">{tf}</b>
                  <span className="text-muted-foreground">{list.length.toLocaleString()} แถว · กำไร {list.filter((e) => e.ret > 0).length.toLocaleString()}</span>
                  {top !== null && <span className={cn("ml-auto font-semibold tabular-nums", toneClass(top))}>สูงสุด {fmtPct(top, 1)}</span>}
                </p>
                <ol className="divide-y">
                  {list.slice(0, shown).map((e, i) => <Line key={e.id} e={e} rank={i + 1} showTf={false} showCoin={multiCoin} showSetup={hasSetups} showFilter={hasFilters} tuned={tuned} labelOf={labelOf} act={act} />)}
                </ol>
                {list.length > shown && (
                  <button type="button" onClick={() => setMore((m) => ({ ...m, [tf]: shown + SECTION }))} className="h-9 w-full border-t text-[11px] text-muted-foreground hover:text-foreground">
                    ดูเพิ่ม (เหลือ {(list.length - shown).toLocaleString()} แถว)
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
