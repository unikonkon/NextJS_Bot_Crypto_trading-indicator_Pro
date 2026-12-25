"use client";

import { useEffect, useMemo, useState } from "react";
import { CaretDown, ChartLine, Funnel, Info, Robot, Warning } from "@phosphor-icons/react";
import { Segmented } from "@/components/ui/segmented";
import { byYear } from "@/lib/engine/backtest";
import { BTC_CAUTION, extrasText } from "@/lib/engine/labels";
import { cn } from "@/lib/utils";
import { fmtDate, fmtPct, toneClass } from "../../lib/format";
import { EquityChart, Sparkline } from "../../ui/equity-chart";
import { YearTable } from "../../ui/year-table";
import { potTfs, sumPots, type PotCurves, type PotStat } from "../lib/pot";
import type { RowRef } from "../lib/setup";
import { getPot, type LabRun } from "../lib/store";
import { filterLabel, nameOf, useLabWords } from "./parts";

const PAGE = 20;
/** 100 baht put in at the start — easier to picture than a percentage */
const of100 = (ret: number) => Math.max(0, 100 + ret).toLocaleString("en-US", { maximumFractionDigits: 0 });

type Sort = "ret" | "dd" | "coins";
const SORTS: { value: Sort; label: string }[] = [
  { value: "ret", label: "กำไรของก้อนรวม" },
  { value: "coins", label: "จำนวนเหรียญที่กำไร" },
  { value: "dd", label: "ร่วงหนักสุดน้อย" },
];

/**
 * Several coins as one pot of money: the same share for every coin on the first day. Shows what became of the whole
 * pot, how deep it fell on the way, and what each coin added to it.
 */
export function PotView({ run, done, onOpen, onBot }: {
  run: LabRun;
  /** Keys of the datasets that finished */
  done: string[];
  /** Show the chart + summary of one coin */
  onOpen: (ref: RowRef) => void;
  /** Trade the whole basket with the bot (left out where there is no bot) */
  onBot?: (refs: RowRef[], pot: { ret: number; dd: number; hold: number }) => void;
}) {
  const w = useLabWords();
  const tfs = useMemo(() => potTfs(run.datasets), [run.datasets]);
  const [picked, setTf] = useState("");
  const tf = tfs.includes(picked) ? picked : tfs.includes("4h") ? "4h" : tfs[tfs.length - 1];
  const [sort, setSort] = useState<Sort>("ret");
  const [open, setOpen] = useState<string | null>(run.strategies.length === 1 ? "first" : null);
  const [limit, setLimit] = useState(PAGE);

  // Curves of the finished coins; more are added while the run goes on
  const [pots, setPots] = useState<Record<string, PotCurves | null>>({});
  const wanted = useMemo(() => run.datasets.filter((d) => d.interval === tf && done.includes(d.key)).map((d) => d.key), [run.datasets, tf, done]);
  const missing = wanted.filter((k) => !(k in pots)).join("\n");
  useEffect(() => {
    if (!missing) return;
    let alive = true;
    void Promise.all(missing.split("\n").map((k) => getPot(run.id, k).catch(() => null).then((p) => [k, p] as const)))
      .then((got) => { if (alive) setPots((prev) => ({ ...prev, ...Object.fromEntries(got) })); });
    return () => { alive = false; };
  }, [missing, run.id]);

  const sets = useMemo(() => run.datasets.filter((d) => d.interval === tf), [run.datasets, tf]);
  const result = useMemo(() => {
    const have = sets.flatMap((d) => { const pot = pots[d.key]; return done.includes(d.key) && pot ? [{ symbol: d.symbol, pot }] : []; });
    return sumPots(have);
  }, [sets, pots, done]);
  const list = useMemo(() => (!result ? [] : [...result.stats].sort((a, b) =>
    sort === "dd" ? a.dd - b.dd : sort === "coins" ? b.profitable / b.coins.length - a.profitable / a.coins.length || b.ret - a.ret : b.ret - a.ret)), [result, sort]);

  if (run.pot === "big") {
    return <p className="flex gap-2 border bg-card p-4 text-xs leading-relaxed text-muted-foreground"><Warning size={15} className="mt-0.5 shrink-0 text-warn" />รอบนี้มีกลยุทธ์และตัวกรองเยอะเกินกว่าจะเก็บเส้นเงินของทุกแบบไว้รวมกัน ลดจำนวนกลยุทธ์ ตัวกรอง หรือ timeframe แล้วรันใหม่</p>;
  }
  if (!run.pot) return null;
  const stepDays = run.pot.step / 86_400_000;
  const share = result ? 100 / result.coins : 0;
  // Opened at first: the row with the filter these settings came with (sent from the chart), else the best one
  const htf = run.config.htf;
  const opened = open === "first" ? (list.find((p) => p.f === `${htf?.indicator}@${htf?.interval}`) ?? list[0])?.key : open;
  const extras = extrasText(run.config);
  const refOf = (p: PotStat, symbol: string): RowRef | null => {
    const d = sets.find((x) => x.symbol === symbol);
    return d ? { s: p.s, f: p.f, key: d.key } : null;
  };

  return (
    <section className="border bg-card">
      <div className="space-y-2 border-b px-3 py-2.5">
        {tfs.length > 1 && <Segmented size="sm" value={tf} onChange={setTf} options={tfs.map((t) => ({ value: t, label: t }))} aria-label="แท่งเทียน" />}
        <p className="text-xs leading-relaxed">
          มีเงิน 100 แบ่งเท่ากันทุก{w.unit}{result && ` (${result.coins} ${w.unit} ${w.unit}ละ ${share.toFixed(share < 10 ? 1 : 0)})`} ตั้งแต่วันแรก แต่ละ{w.unit}เทรดด้วยเงินของตัวเอง ไม่โยกเงินข้ามกัน ตัวเลขคือเงินทั้งก้อนตอนจบ
        </p>
        {result && (
          <p className="text-[11px] tabular-nums text-muted-foreground">
            ถ้าแบ่งเงินซื้อแล้วถือเฉยๆ: เหลือ <b className={toneClass(result.hold.ret)}>{of100(result.hold.ret)}</b> · ระหว่างทางร่วงหนักสุด −{result.hold.dd.toFixed(0)}%
          </p>
        )}
        {extras.length > 0 && (
          <p className="flex gap-1.5 text-[11px] leading-snug">
            <Funnel size={13} className="mt-px shrink-0 text-primary" />
            <span>ทุกแบบในรอบนี้: <b>{extras.join(" · ")}</b>{run.config.btcFilter && <span className="mt-0.5 block text-warn">{BTC_CAUTION}</span>}</span>
          </p>
        )}
        {result && list.length > 1 && (
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="เรียงตาม" className="h-9 w-full border bg-background px-2 text-[11px] outline-none focus:border-ring sm:w-auto">
            {SORTS.map((s) => <option key={s.value} value={s.value}>เรียงตาม: {s.label}</option>)}
          </select>
        )}
      </div>

      {!result ? (
        <p className="p-4 text-center text-xs text-muted-foreground">{missing ? "กำลังอ่านผลจากเครื่อง…" : `รอผลอย่างน้อย 2 ${w.unit}ของแท่ง ${tf}`}</p>
      ) : (
        <ul className="divide-y">
          {list.slice(0, limit).map((p, i) => {
            const isOpen = opened === p.key;
            return (
              <li key={p.key}>
                <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : p.key)} className={cn("flex w-full items-center gap-2.5 px-3 py-2.5 text-left hover:bg-muted/40", isOpen && "bg-muted/40")}>
                  <span className={cn("w-5 shrink-0 text-center text-[11px] tabular-nums", i < 3 ? "font-bold" : "text-muted-foreground")}>{i + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold">{nameOf(p.s)}</span>
                    <span className="mt-0.5 flex flex-wrap gap-x-2 text-[10px] tabular-nums text-muted-foreground">
                      <span className={p.f ? "text-primary" : undefined}>{p.f ? `กรอง ${filterLabel(p.f)}` : run.config.btcFilter ? "กรองด้วย BTC อย่างเดียว" : "ไม่กรอง"}</span>
                      <span>กำไร <b className={p.profitable * 2 >= p.coins.length ? "text-up" : "text-down"}>{p.profitable}/{p.coins.length}</b> {w.unit}</span>
                      <span>ร่วงหนักสุด −{p.dd.toFixed(0)}%</span>
                    </span>
                  </span>
                  <span className="hidden sm:block"><Sparkline values={sample(p.curve)} /></span>
                  <span className="shrink-0 text-right leading-tight">
                    <span className={cn("block text-sm font-bold tabular-nums", toneClass(p.ret))}>{of100(p.ret)}</span>
                    <span className="block text-[10px] tabular-nums text-muted-foreground">{fmtPct(p.ret, 1)}</span>
                  </span>
                  <CaretDown size={12} className={cn("shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-180")} />
                </button>
                {isOpen && (
                  <div className="space-y-3 bg-muted/20 px-3 pb-3 pt-2">
                    <EquityChart curve={p.curve} benchmark={result.hold.curve} height={150} />
                    <p className="flex flex-wrap justify-between gap-x-3 text-[10px] text-muted-foreground">
                      <span>{fmtDate(run.window!.start, true).split(",")[0]}</span>
                      <span className="flex gap-3"><span><span className="mr-1 inline-block h-0.5 w-3 bg-up align-middle" />เงินทั้งก้อน</span><span><span className="mr-1 inline-block w-3 border-t border-dashed border-current align-middle" />ซื้อแล้วถือ</span></span>
                      <span>{fmtDate(run.window!.end, true).split(",")[0]}</span>
                    </p>
                    <YearTable rows={yearsOfPot(run, p.curve, result.hold.curve)} />
                    <p className="text-xs leading-relaxed">
                      เทรด{w.unit}เดียวด้วยวิธีนี้ จบที่ <b className={toneClass(p.coins[p.coins.length - 1].ret)}>{of100(p.coins[p.coins.length - 1].ret)}</b> ({w.symbol(p.coins[p.coins.length - 1].symbol)}) ถึง <b className={toneClass(p.coins[0].ret)}>{of100(p.coins[0].ret)}</b> ({w.symbol(p.coins[0].symbol)}) แล้วแต่เลือกถูกตัวไหม
                      และร่วงหนักสุดเฉลี่ย −{p.aloneDd.toFixed(0)}% พอแบ่งเงินแล้วทั้งก้อนร่วงหนักสุด −{p.dd.toFixed(0)}%
                    </p>
                    <div className="grid grid-cols-3 gap-1 sm:grid-cols-5">
                      {p.coins.map((c) => {
                        const ref = refOf(p, c.symbol);
                        return (
                          <button key={c.symbol} type="button" disabled={!ref} onClick={() => ref && onOpen(ref)} title="ดูกราฟ + สรุป"
                            className={cn("flex h-11 flex-col items-center justify-center border text-[11px] tabular-nums hover:border-primary", c.ret > 0 ? "bg-up/10" : "bg-down/10")}>
                            <b className="leading-tight">{w.symbol(c.symbol)}</b><span className={cn("leading-tight", toneClass(c.ret))}>{fmtPct(c.ret, 0)}</span>
                          </button>
                        );
                      })}
                    </div>
                    <p className="flex items-center gap-1 text-[10px] text-muted-foreground"><ChartLine size={12} className="shrink-0" /> แตะ{w.unit}เพื่อดูกราฟของ{w.unit}นั้น</p>
                    {onBot && (
                      <button type="button" onClick={() => onBot(p.coins.flatMap((c) => refOf(p, c.symbol) ?? []), { ret: p.ret, dd: p.dd, hold: result.hold.ret })} className="flex h-11 w-full items-center justify-center gap-2 border border-primary text-xs font-semibold hover:bg-primary/10">
                        <Robot size={16} /> ใช้ทั้งชุดกับบอท ({p.coins.length} {w.unit})
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {list.length > limit && (
        <button type="button" onClick={() => setLimit((n) => n + PAGE)} className="h-10 w-full border-t text-[11px] text-muted-foreground hover:text-foreground">ดูเพิ่ม ({list.length - limit} แบบ)</button>
      )}
      <p className="flex gap-1.5 border-t px-3 py-2 text-[10px] leading-snug text-muted-foreground">
        <Info size={12} className="mt-px shrink-0" />
        <span>
          ร่วงหนักสุดวัดจากยอดเงิน{stepDays === 1 ? "ทุกสิ้นวัน" : `ทุก ${stepDays} วัน`} ระหว่างนั้นอาจลึกกว่านี้ · {w.unit}ที่เข้าตลาดทีหลังหรือยังไม่มีสัญญาณ เงินส่วนนั้นรอเป็นเงินสด ·{" "}
          {w.unit}ที่รันไม่ได้ไม่นับรวม · {w.unit}ที่เลือกวันนี้คือตัวที่รอดมาได้ ผลย้อนหลังจึงมักดูดีกว่าความจริง
        </span>
      </p>
    </section>
  );
}

/** The pot cut into calendar years: point 0 of the curves is the start, the rest are the grid times */
function yearsOfPot(run: LabRun, curve: number[], hold: number[]) {
  const g = run.pot;
  if (!g || g === "big" || !run.window) return [];
  const end = run.window.end;
  const time = curve.slice(1).map((_, k) => Math.min(end, g.start + (k + 1) * g.step));
  return byYear(time, curve.slice(1), hold.slice(1), g.start);
}

/** A short version of the curve for the row */
function sample(v: number[]): number[] {
  const n = 40;
  return v.length <= n ? v : Array.from({ length: n }, (_, i) => v[Math.round((i * (v.length - 1)) / (n - 1))]);
}
