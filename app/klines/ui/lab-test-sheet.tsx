"use client";

import { useEffect, useMemo, useState } from "react";
import { Clock, Database, Flask, Funnel, Play, Plus, Warning, X } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { HtfInterval, Params } from "@/lib/engine/types";
import type { Interval } from "@/lib/types/kline";
import { isKeepEnabled, listStoredBars, type StoredBarsMeta } from "../lib/kline-store";
import { SYMBOL_CATEGORIES } from "../lib/symbols";
import { useLocalState } from "../lib/use-local-state";
import { baseOf, DEFAULT_PLAN, estimateSeconds, LAB_MAX_BARS, LAB_TFS, PERIODS, readSpeed, sizeOf, type LabPlan } from "../lab/lib/plan";
import { Chip, fmtCompact, fmtDur, Label } from "../lab/ui/parts";

const TOP = SYMBOL_CATEGORIES[0].coins.map((c) => `${c}USDT`);
const NO_FILES: never[] = [];
/** Fewer bars than this cannot be tested at all */
const MIN_BARS = 50;

/** What is remembered between uses (the coins are kept by the page: the coin picker fills them too) */
interface Prefs {
  tfs: Interval[];
  period: string;
  from: string;
  to: string;
  withFilter: boolean;
}
const DEFAULT_PREFS: Prefs = { tfs: ["5m", "15m", "30m", "1h", "2h", "4h", "1d"], period: "1y", from: "", to: "", withFilter: true };

interface Props {
  open: boolean;
  onClose: () => void;
  /** The strategy on the chart */
  strategyId: string;
  name: string;
  /** Pair and timeframe of the chart */
  symbol: string;
  chartTf: Interval;
  /** Other pairs to test as well */
  coins: string[];
  onCoins: (pairs: string[]) => void;
  /** Open the coin picker to choose them */
  onPickCoins: () => void;
  /** Trend filter applied to the strategy on the chart (null = none) */
  filter: { indicator: string; interval: HtfInterval; label: string } | null;
  /** The chart's own period as plan dates (null when the lab cannot mirror it) */
  chartRange: { from: string; to: string } | null;
  /** Settings per indicator — only used to size the run */
  paramsById: Record<string, Params>;
  /** Hand the plan to the test lab; `start` = run it right away */
  onRun: (patch: Partial<LabPlan>, start: boolean) => void;
}

function Body(p: Props) {
  const [prefs, setPrefs] = useLocalState<Prefs>("klines.labTest", DEFAULT_PREFS);
  const [stored, setStored] = useState<StoredBarsMeta[]>([]);
  const [env] = useState(() => ({ now: Date.now(), keep: isKeepEnabled(), speed: readSpeed() }));
  useEffect(() => {
    let alive = true;
    listStoredBars().then((s) => { if (alive) setStored(s); }).catch(() => { /* no local database — everything counts as "to download" */ });
    return () => { alive = false; };
  }, []);

  const set = (patch: Partial<Prefs>) => setPrefs((prev) => ({ ...prev, ...patch }));
  const tfs = LAB_TFS.filter((t) => prefs.tfs.includes(t));
  const toggleTf = (t: Interval) => set({ tfs: prefs.tfs.includes(t) ? prefs.tfs.filter((x) => x !== t) : [...prefs.tfs, t] });
  const others = p.coins.filter((c) => c !== p.symbol);
  const coins = useMemo(() => [p.symbol, ...p.coins.filter((c) => c !== p.symbol)], [p.symbol, p.coins]);
  const chartTfOk = LAB_TFS.includes(p.chartTf);
  const useFilter = !!p.filter && prefs.withFilter;
  const sameAsChart = !!p.chartRange && prefs.period === "custom" && prefs.from === p.chartRange.from && prefs.to === p.chartRange.to;

  const patch = useMemo<Partial<LabPlan>>(() => ({
    source: "binance", coins, tfs: prefs.tfs, period: prefs.period, from: prefs.from, to: prefs.to,
    pick: "custom", ids: [p.strategyId], override: null, filterOn: useFilter,
    ...(useFilter && p.filter ? { filters: [p.filter.indicator], htfTfs: [p.filter.interval] } : {}),
  }), [coins, prefs, p.strategyId, p.filter, useFilter]);
  const size = useMemo(
    () => sizeOf({ ...DEFAULT_PLAN, ...patch }, { now: env.now, favorites: [], params: p.paramsById, csvFiles: NO_FILES, stored, keep: env.keep }),
    [patch, env, p.paramsById, stored],
  );
  const cut = size.sets.filter((s) => s.cut).length;
  const noFilterSets = useFilter ? size.sets.filter((s) => s.pairs.length === 0).length : 0;
  // A test needs the indicator's warm-up plus bars to evaluate — a large timeframe over a short period has too few
  const tooShort = tfs.filter((tf) => (size.sets.find((s) => s.interval === tf)?.bars ?? MIN_BARS) < MIN_BARS);
  const ready = size.sets.length > 0;
  const missing = !tfs.length ? "เลือก timeframe อย่างน้อย 1 ค่า" : !size.window ? "ใส่วันที่เริ่มต้น (ก่อนวันสิ้นสุด)" : "";

  return (
    <>
      <div className="space-y-5 p-4">
        {/* Timeframes */}
        <section className="space-y-2">
          <Label>Timeframe ที่จะทดสอบ <span className="text-muted-foreground">{tfs.length} ค่า</span></Label>
          <div className="flex flex-wrap gap-1">
            <Chip on={tfs.length === LAB_TFS.length} onClick={() => set({ tfs: [...LAB_TFS] })}>ทุก timeframe</Chip>
            <Chip onClick={() => set({ tfs: ["5m", "15m", "1h"] })}>สั้น 5m·15m·1h</Chip>
            <Chip onClick={() => set({ tfs: ["1h", "4h", "1d"] })}>กลาง 1h·4h·1d</Chip>
            {chartTfOk && <Chip on={tfs.length === 1 && tfs[0] === p.chartTf} onClick={() => set({ tfs: [p.chartTf] })}>เฉพาะกราฟ ({p.chartTf})</Chip>}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {LAB_TFS.map((tf) => {
              const on = prefs.tfs.includes(tf);
              return (
                <button key={tf} type="button" aria-pressed={on} onClick={() => toggleTf(tf)} title={tf === p.chartTf ? "timeframe ของกราฟตอนนี้" : undefined}
                  className={cn("relative h-9 border text-[11px] font-medium tabular-nums transition-colors",
                    on ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                  {tf}
                  {tf === p.chartTf && <span className={cn("absolute right-1 top-1 size-1.5 rounded-full", on ? "bg-primary-foreground" : "bg-primary")} />}
                </button>
              );
            })}
          </div>
          <p className="text-[10px] text-muted-foreground">จุด = timeframe ของกราฟตอนนี้ · แตะเพื่อเลือก / เอาออกทีละค่า</p>
        </section>

        {/* Period */}
        <section className="space-y-2">
          <Label>ระยะเวลา <span className="text-muted-foreground">{prefs.period === "custom" ? "ช่วงวันที่" : "ย้อนหลังถึงปัจจุบัน"}</span></Label>
          <div className="flex flex-wrap gap-1">
            {PERIODS.map((x) => <Chip key={x.id} on={prefs.period === x.id && !sameAsChart} onClick={() => set({ period: x.id })}>{x.label}</Chip>)}
            {p.chartRange && (
              <Chip on={sameAsChart} onClick={() => set({ period: "custom", from: p.chartRange!.from, to: p.chartRange!.to })}>เท่ากับกราฟ</Chip>
            )}
          </div>
          {prefs.period === "custom" && (
            <div className="grid grid-cols-2 gap-2">
              {(["from", "to"] as const).map((k) => (
                <label key={k} className="space-y-1">
                  <span className="text-[10px] text-muted-foreground">{k === "from" ? "ตั้งแต่" : "ถึง (เว้นว่าง = ปัจจุบัน)"}</span>
                  <input type="date" value={prefs[k]} onChange={(e) => set({ [k]: e.target.value })}
                    className="h-9 w-full border bg-background px-2 text-[11px] outline-none focus:border-ring" />
                </label>
              ))}
            </div>
          )}
        </section>

        {/* Coins */}
        <section className="space-y-2">
          <Label>เหรียญ <span className="text-muted-foreground">{coins.length} เหรียญ</span></Label>
          <div className="flex max-h-28 flex-wrap gap-1 overflow-y-auto">
            <span className="inline-flex h-8 items-center gap-1.5 border border-primary/60 bg-primary/10 px-2 text-[11px] font-semibold">
              {baseOf(p.symbol)} <span className="text-[9px] font-normal text-muted-foreground">บนกราฟ</span>
            </span>
            {others.map((c) => (
              <span key={c} className="inline-flex h-8 items-center border bg-background pl-2 text-[11px] font-medium">
                {baseOf(c)}
                <button type="button" aria-label={`เอา ${baseOf(c)} ออก`} onClick={() => p.onCoins(p.coins.filter((x) => x !== c))}
                  className="grid h-8 w-7 place-items-center text-muted-foreground hover:text-foreground"><X size={10} /></button>
              </span>
            ))}
          </div>
          <div className="flex flex-wrap gap-1">
            <Chip dashed onClick={p.onPickCoins}><Plus size={11} /> เพิ่มเหรียญ…</Chip>
            {[5, 10].map((n) => <Chip key={n} onClick={() => p.onCoins(TOP.slice(0, n))}>Top {n}</Chip>)}
            {others.length > 0 && <Chip onClick={() => p.onCoins([])}>เฉพาะ {baseOf(p.symbol)}</Chip>}
          </div>
        </section>

        {/* The filter applied on the chart */}
        {p.filter && (
          <label className="flex cursor-pointer items-start gap-3 border px-3 py-2.5">
            <Switch checked={prefs.withFilter} onChange={(withFilter) => set({ withFilter })} aria-label="ทดสอบคู่กับตัวกรองที่ใช้อยู่" className="mt-0.5" />
            <span className="min-w-0 text-[11px] leading-snug">
              <span className="flex items-center gap-1 font-medium"><Funnel size={13} className="shrink-0" /> ทดสอบคู่กับตัวกรอง {p.filter.label} ด้วย</span>
              <span className="text-[10px] text-muted-foreground">แต่ละชุดข้อมูลรันทั้งแบบกรองและไม่กรอง เพื่อเทียบกัน · ใช้ได้กับ timeframe ที่เล็กกว่าตัวกรองเท่านั้น</span>
            </span>
          </label>
        )}

        {size.sets.length > 0 && (
          <div className="space-y-1 border-l-2 border-primary/50 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
            <p className="flex items-start gap-1 tabular-nums"><Database size={12} className="mt-px shrink-0" />
              <span>รวม {fmtCompact(size.bars)} แท่ง · ในเครื่องมีแล้ว {fmtCompact(size.bars - size.toLoad)} · ต้องโหลดเพิ่ม {fmtCompact(size.toLoad)} แท่ง</span></p>
            <p className="tabular-nums">ต่อเหรียญ: {tfs.map((tf) => `${tf} ${fmtCompact(size.sets.find((s) => s.interval === tf)?.bars ?? 0)}`).join(" · ")}</p>
            {tooShort.length > 0 && (
              <p className="text-warn">{tooShort.join(" · ")} มีไม่ถึง {MIN_BARS} แท่งในระยะเวลานี้ — จะทดสอบไม่ได้ เลือกระยะเวลาให้ยาวขึ้น หรือเอา timeframe นั้นออก</p>
            )}
            {cut > 0 && <p className="text-warn">{cut} ชุดยาวเกิน {LAB_MAX_BARS.toLocaleString()} แท่ง — ใช้ {LAB_MAX_BARS.toLocaleString()} แท่งล่าสุด</p>}
            {noFilterSets > 0 && <p className="text-warn">{noFilterSets} ชุดใช้ตัวกรองไม่ได้ (timeframe ไม่เล็กกว่าตัวกรอง) — ชุดนั้นรันแบบไม่กรองอย่างเดียว</p>}
            <p>เหรียญที่เข้าตลาดทีหลังใช้ข้อมูลเท่าที่มี · พารามิเตอร์ ทิศทาง และ SL/TP ตามที่ตั้งไว้ในแท็บกลยุทธ์</p>
          </div>
        )}
      </div>

      <div className="sticky bottom-0 space-y-1.5 border-t bg-background px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <p className="text-[11px] leading-snug tabular-nums">
          {coins.length} เหรียญ × {tfs.length} timeframe = <b>{size.sets.length} ชุดข้อมูล</b>{useFilter && " · กรอง + ไม่กรอง"}
          {ready && <span className="ml-1.5 inline-flex items-center gap-1 text-[10px] text-muted-foreground"><Clock size={11} /> ประมาณ {fmtDur(estimateSeconds(size, env.speed))}</span>}
        </p>
        {size.runs > 20_000 && <p className="flex gap-1 text-[10px] text-warn"><Warning size={12} className="shrink-0" /> ชุดใหญ่ ใช้เวลานาน — หยุดแล้วกลับมารันต่อได้ในห้องทดสอบ</p>}
        {!ready && <p className="text-[10px] text-warn">{missing}</p>}
        <div className="flex gap-1.5">
          <Button size="lg" className="h-11 min-w-0 flex-1 text-sm" disabled={!ready} onClick={() => p.onRun(patch, true)}>
            <Play size={14} weight="fill" /> <span className="truncate">ทดสอบ {size.sets.length} ชุดข้อมูล</span>
          </Button>
          <Button variant="outline" size="lg" className="h-11 shrink-0" onClick={() => p.onRun(patch, false)} title="เปิดห้องทดสอบด้วยแผนนี้โดยยังไม่รัน — เพิ่ม indicator หรือตัวกรองอื่นที่นั่นได้">
            <Flask size={14} /> <span className="hidden sm:inline">ตั้งค่าเพิ่ม</span>
          </Button>
        </div>
        <p className="text-[10px] text-muted-foreground">ผลแสดงในห้องทดสอบเป็นตาราง เหรียญ × timeframe · แตะช่องเพื่อดูกราฟ และบันทึกผลได้</p>
      </div>
    </>
  );
}

/**
 * "Test this strategy wider": the strategy on the chart, with the settings made there, on several timeframes,
 * a chosen period and more coins. The run itself happens in the test lab (results, history, saving).
 */
export function LabTestSheet(p: Props) {
  return (
    <Sheet open={p.open} onClose={p.onClose} className="sm:w-[480px]"
      title={<>ทดสอบ {p.name}</>}
      description="หลาย timeframe · เลือกระยะเวลา · เพิ่มเหรียญอื่น — ใช้ค่าที่ตั้งไว้ในแท็บกลยุทธ์">
      {p.open && <Body {...p} />}
    </Sheet>
  );
}
