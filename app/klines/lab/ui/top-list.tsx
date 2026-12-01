"use client";

import { useMemo, useState } from "react";
import { ChartLine } from "@phosphor-icons/react";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { INTERVAL_MINUTES, type Interval } from "@/lib/types/kline";
import { fmtPct, toneClass } from "../../lib/format";
import { baseOf } from "../lib/plan";
import { rowKey, type LabSummary } from "../lib/results";
import type { LabDatasetState } from "../lib/store";
import { filterLabel, nameOf } from "./parts";

/** One line of the profit ranking: a strategy on one coin + timeframe, or its average over the coins of a timeframe */
interface Entry {
  id: string;
  s: string;
  f: string | null;
  tf: string;
  ret: number;
  trades: number;
  win: number;
  dd: number;
  /** Set for a single backtest (it can be opened on the chart) */
  dsKey: string | null;
  coin: string;
  /** Averages: coins it ran on / with a profit, and the worst of them */
  n: number;
  profitable: number;
  worst: { coin: string; ret: number } | null;
}

type TfMode = "all" | "split";
type CoinMode = "each" | "avg";
const PAGE = 20;
const SECTION = 10;

const tfOf = (d: LabDatasetState) => d.interval || "—";
const coinOf = (d: LabDatasetState) => (d.symbol ? baseOf(d.symbol) : d.key.replace(/\.csv$/, ""));
const minutes = (tf: string) => INTERVAL_MINUTES[tf as Interval] ?? Number.MAX_SAFE_INTEGER;

function Line({ e, rank, showTf, onOpen }: { e: Entry; rank: number; showTf: boolean; onOpen: (s: string, f: string | null, datasetKey: string) => void }) {
  return (
    <li className="flex items-center gap-2.5 px-3 py-1.5">
      <span className={cn("w-5 shrink-0 text-center text-[11px] tabular-nums", rank <= 3 ? "font-bold" : "text-muted-foreground")}>{rank}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-[11px] font-semibold">{nameOf(e.s)}</span>
          {showTf && <span className="shrink-0 bg-muted px-1 text-[10px] font-medium tabular-nums">{e.tf}</span>}
          {e.coin && <span className="shrink-0 text-[10px] font-medium text-muted-foreground">{e.coin}</span>}
        </span>
        <span className="block truncate text-[10px] tabular-nums text-muted-foreground">
          {e.dsKey
            ? <>{e.f ? `กรอง ${filterLabel(e.f)}` : "ไม่กรอง"} · {e.trades} ไม้ · ชนะ {e.win.toFixed(0)}% · DD −{e.dd.toFixed(0)}%</>
            : <>เฉลี่ย {e.n} เหรียญ · กำไร <b className={e.profitable === e.n ? "text-up" : e.profitable === 0 ? "text-down" : "text-foreground"}>{e.profitable}/{e.n}</b>
                {e.worst && e.n > 1 && <> · แย่สุด <span className={toneClass(e.worst.ret)}>{fmtPct(e.worst.ret, 0)}</span> {e.worst.coin}</>}
                {e.f && ` · กรอง ${filterLabel(e.f)}`}</>}
        </span>
      </span>
      <span className={cn("shrink-0 text-xs font-bold tabular-nums", toneClass(e.ret))}>{fmtPct(e.ret, 1)}</span>
      {e.dsKey && (
        <button type="button" onClick={() => onOpen(e.s, e.f, e.dsKey!)} title="เปิดบนกราฟ" aria-label={`เปิด ${nameOf(e.s)} ${e.coin} ${e.tf} บนกราฟ`}
          className="grid size-7 shrink-0 place-items-center border text-muted-foreground hover:text-foreground"><ChartLine size={13} /></button>
      )}
    </li>
  );
}

/**
 * Profit ranking, best first: every timeframe in one list, or one list per timeframe —
 * and, when several coins were tested, each coin on its own or the average over the coins.
 */
export function TopList({ sum, onOpen }: { sum: LabSummary; onOpen: (s: string, f: string | null, datasetKey: string) => void }) {
  const [tfMode, setTfMode] = useState<TfMode>("all");
  const [coinMode, setCoinMode] = useState<CoinMode>("each");
  const [limit, setLimit] = useState(PAGE);
  const [more, setMore] = useState<Record<string, number>>({});

  const tfs = useMemo(() => [...new Set(sum.done.map(tfOf))].sort((a, b) => minutes(a) - minutes(b)), [sum.done]);
  const multiCoin = useMemo(() => new Set(sum.done.map(coinOf)).size > 1, [sum.done]);
  const mode: CoinMode = multiCoin ? coinMode : "each";

  const entries = useMemo(() => {
    const out: Entry[] = [];
    if (mode === "each") {
      for (const d of sum.done) {
        for (const r of sum.bestIn.get(d.key) ?? []) {
          out.push({ id: `${r.s}|${d.key}`, s: r.s, f: r.f, tf: tfOf(d), ret: r.ret, trades: r.n, win: r.win, dd: r.dd, dsKey: d.key, coin: coinOf(d), n: 1, profitable: r.ret > 0 ? 1 : 0, worst: null });
        }
      }
    } else {
      // One setup per strategy (the one the "strategies" view shows), averaged over the coins of each timeframe
      for (const tf of tfs) {
        const sets = sum.done.filter((d) => tfOf(d) === tf);
        for (const st of sum.perStrategy) {
          const got = sets
            .map((d) => ({ d, r: sum.byKey.get(rowKey(st.s, d.key, st.f)) ?? sum.byKey.get(rowKey(st.s, d.key, null)) }))
            .filter((x): x is { d: LabDatasetState; r: NonNullable<typeof x.r> } => !!x.r);
          if (!got.length) continue;
          const avg = (f: (x: (typeof got)[number]) => number) => got.reduce((a, x) => a + f(x), 0) / got.length;
          const worst = got.reduce((a, x) => (x.r.ret < a.r.ret ? x : a));
          out.push({
            id: `${st.s}|${tf}`, s: st.s, f: st.f, tf, ret: avg((x) => x.r.ret), trades: Math.round(avg((x) => x.r.n)), win: avg((x) => x.r.win), dd: avg((x) => x.r.dd),
            dsKey: null, coin: "", n: got.length, profitable: got.filter((x) => x.r.ret > 0).length, worst: { coin: coinOf(worst.d), ret: worst.r.ret },
          });
        }
      }
    }
    return out.sort((a, b) => b.ret - a.ret);
  }, [sum, tfs, mode]);

  const byTf = useMemo(() => tfs.map((tf) => ({ tf, list: entries.filter((e) => e.tf === tf) })), [tfs, entries]);

  return (
    <section className="space-y-3">
      <div className="space-y-2 border bg-card p-3">
        <div className={cn("grid gap-2", multiCoin && "sm:grid-cols-2")}>
          <Segmented<TfMode> size="sm" aria-label="Timeframe" value={tfMode} onChange={(v) => { setTfMode(v); setLimit(PAGE); }}
            options={[{ value: "all", label: `รวมทุก timeframe (${tfs.length})` }, { value: "split", label: "แยกตาม timeframe" }]} />
          {multiCoin && (
            <Segmented<CoinMode> size="sm" aria-label="เหรียญ" value={coinMode} onChange={(v) => { setCoinMode(v); setLimit(PAGE); }}
              options={[{ value: "each", label: "แยกแต่ละเหรียญ" }, { value: "avg", label: "เฉลี่ยทุกเหรียญ" }]} />
          )}
        </div>
        <p className="text-[10px] leading-snug text-muted-foreground">
          เรียงจากกำไรสูงสุดลงมา ·{" "}
          {mode === "each"
            ? "1 แถว = กลยุทธ์ 1 ตัวบนเหรียญ + timeframe เดียว (การตั้งค่าที่ดีที่สุดของมันในชุดนั้น) · กด ไอคอนกราฟ เพื่อเปิดบนกราฟ"
            : "1 แถว = กลยุทธ์ 1 ตัวใน timeframe นั้น เฉลี่ยทุกเหรียญที่ทดสอบ"}
        </p>
      </div>

      {tfMode === "all" ? (
        <div className="border bg-card">
          <ol className="divide-y">
            {entries.slice(0, limit).map((e, i) => <Line key={e.id} e={e} rank={i + 1} showTf onOpen={onOpen} />)}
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
            const best = list[0];
            return (
              <div key={tf} className="self-start border bg-card">
                <p className="flex items-baseline gap-2 border-b bg-muted/40 px-3 py-1.5 text-[11px]">
                  <b className="text-xs tabular-nums">{tf}</b>
                  <span className="text-muted-foreground">{list.length.toLocaleString()} แถว · กำไร {list.filter((e) => e.ret > 0).length.toLocaleString()}</span>
                  {best && <span className={cn("ml-auto font-semibold tabular-nums", toneClass(best.ret))}>สูงสุด {fmtPct(best.ret, 1)}</span>}
                </p>
                <ol className="divide-y">
                  {list.slice(0, shown).map((e, i) => <Line key={e.id} e={e} rank={i + 1} showTf={false} onOpen={onOpen} />)}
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
