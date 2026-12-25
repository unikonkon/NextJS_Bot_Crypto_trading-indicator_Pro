"use client";

/**
 * Hold a set of coins only while BTC is above its long average: what that did over past years next to simply
 * holding, how much the answer depends on the length chosen, where BTC stands today — and a way to the alert.
 */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, BellRinging, CircleNotch, TrendDown, TrendUp, Warning } from "@phosphor-icons/react";
import { PageHeader, headerAction } from "@/components/page-header";
import { Segmented } from "@/components/ui/segmented";
import { HOLD_DEFAULT, HOLD_LENGTHS, HOLD_MIN_COINS, holdNow, testHold } from "@/lib/btc-hold";
import { byYear } from "@/lib/engine/backtest";
import { DEFAULT_CONFIG, REAL_SLIPPAGE } from "@/lib/engine/types";
import { cn } from "@/lib/utils";
import { WINS_COINS } from "../../lib/coin-wins";
import { fmtDay, fmtPrice, toneClass } from "../../lib/format";
import { EquityChart } from "../../ui/equity-chart";
import { YearTable } from "../../ui/year-table";
import { loadHoldBars, type HoldBars } from "../lib/btc-bars";

const DAY = 86_400_000;
const PAIRS = WINS_COINS.map((c) => `${c}USDT`);
const coinText = (pair: string) => pair.replace(/USDT$/, "");
type Years = "2" | "3" | "5";
type Cost = "real" | "fee";
const COST: Record<Cost, number> = { fee: DEFAULT_CONFIG.feesPct / 100, real: (DEFAULT_CONFIG.feesPct + REAL_SLIPPAGE) / 100 };
/** What 100 became */
const of100 = (pct: number) => Math.round(100 + pct).toLocaleString("en-US");

function Stat({ label, value, sub, className }: { label: string; value: string; sub?: string; className?: string }) {
  return (
    <div>
      <dt className="text-xs leading-tight text-muted-foreground">{label}</dt>
      <dd className={cn("text-xl font-bold tabular-nums leading-tight", className)}>{value}</dd>
      {sub && <dd className="text-xs leading-tight tabular-nums text-muted-foreground">{sub}</dd>}
    </div>
  );
}

export default function BtcHoldPage() {
  const [years, setYears] = useState<Years>("5");
  const [cost, setCost] = useState<Cost>("real");
  const [length, setLength] = useState<number>(HOLD_DEFAULT);
  const [picked, setPicked] = useState<string[]>(PAIRS);
  const [loaded, setLoaded] = useState<{ years: Years; bars: HoldBars } | null>(null);
  const [failed, setFailed] = useState<{ years: Years; text: string } | null>(null);
  const [progress, setProgress] = useState(0);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    const from = Math.floor(Date.now() / DAY - Number(years) * 365) * DAY;
    loadHoldBars(PAIRS, from, ctrl.signal, (n) => { if (!ctrl.signal.aborted) setProgress(n); })
      .then((bars) => { if (!ctrl.signal.aborted) { setLoaded({ years, bars }); setFailed(null); } })
      .catch((err) => { if (!ctrl.signal.aborted) { ctrl.abort(); setFailed({ years, text: err instanceof Error ? err.message : String(err) }); } });
    return () => ctrl.abort();
  }, [years, attempt]);

  const bars = loaded?.years === years ? loaded.bars : null;
  const error = failed?.years === years ? failed.text : null;
  const used = useMemo(() => (bars ? picked.filter((p) => bars.coins[p]) : []), [bars, picked]);
  const tests = useMemo(() => {
    if (!bars || used.length < HOLD_MIN_COINS) return null;
    const closes = used.map((p) => bars.coins[p]);
    return HOLD_LENGTHS.map((n) => ({ length: n, r: testHold(bars.btc, closes, bars.from, n, COST[cost]) }));
  }, [bars, used, cost]);
  // The state of today does not depend on the period: the bars of any period loaded before will do
  const now = useMemo(() => (loaded ? holdNow(loaded.bars.btc, length) : null), [loaded, length]);
  const r = tests?.find((t) => t.length === length)?.r ?? null;
  const rets = tests?.flatMap((t) => (t.r ? [t.r.ret] : [])) ?? [];
  const top = Math.max(100, ...rets.map((v) => 100 + v), 100 + (r?.holdRet ?? 0));
  const yearRows = useMemo(() => (r ? byYear(r.time.slice(1), r.curve.slice(1), r.hold.slice(1), r.time[0]) : []), [r]);
  const better = r ? tests!.filter((t) => t.r && t.r.ret > t.r.holdRet).length : 0;

  const toggle = (p: string) => setPicked((list) => (list.includes(p) ? (used.length > HOLD_MIN_COINS || !used.includes(p) ? list.filter((x) => x !== p) : list) : PAIRS.filter((x) => x === p || list.includes(x))));

  return (
    <div className="min-h-[calc(100dvh-var(--shell))] bg-background text-foreground">
      <PageHeader className="max-w-3xl" title="ถือทั้งชุดตามเส้น BTC" sub="ถือเฉพาะตอน BTC อยู่เหนือค่าเฉลี่ย"
        back={<Link href="/klines/lab" aria-label="กลับไปห้องทดสอบ" className={cn(headerAction, "w-10 px-0")}><ArrowLeft size={16} /></Link>} />

      <main className="mx-auto max-w-3xl space-y-4 px-3 py-4 lg:px-4">
        <p className="text-sm leading-relaxed">
          ดูราคาปิดรายวันของ BTC อย่างเดียว อยู่<b>เหนือ</b>ค่าเฉลี่ย {length} วัน ซื้อทุกเหรียญในชุดเท่ากันแล้วถือ พอปิด<b>ต่ำกว่า</b> ขายทั้งชุดเป็นเงินสด
        </p>

        {now && (
          <section className={cn("rounded-xl border p-4", now.above ? "border-up/40 bg-up/10" : "border-down/40 bg-down/10")} aria-label="สถานะตอนนี้">
            <p className={cn("flex items-center gap-2 text-base font-bold", now.above ? "text-up" : "text-down")}>
              {now.above ? <TrendUp size={20} weight="bold" className="shrink-0" /> : <TrendDown size={20} weight="bold" className="shrink-0" />}
              {now.above ? "ตอนนี้กฎนี้ให้ถือทั้งชุด" : "ตอนนี้กฎนี้ให้ถือเงินสด"}
            </p>
            <p className="mt-1 text-xs leading-relaxed tabular-nums text-muted-foreground">
              BTC ปิดที่ {fmtPrice(now.close)} {now.above ? "สูงกว่า" : "ต่ำกว่า"}เส้น {length} วัน ({fmtPrice(now.line)}) อยู่ {Math.abs(now.gap).toFixed(1)}%
              {now.since && <> · อยู่ฝั่งนี้ตั้งแต่ {fmtDay(now.since.time)}</>}
            </p>
          </section>
        )}

        <div className="grid gap-2 sm:grid-cols-2">
          <Segmented<Years> value={years} onChange={(y) => { setYears(y); setProgress(0); }} aria-label="ช่วงเวลา" options={[{ value: "2", label: "2 ปี" }, { value: "3", label: "3 ปี" }, { value: "5", label: "5 ปี" }]} />
          <Segmented<Cost> value={cost} onChange={setCost} aria-label="ต้นทุนที่หัก" options={[{ value: "real", label: "รวมราคาเลื่อน" }, { value: "fee", label: "แค่ค่าธรรมเนียม" }]} />
        </div>

        {!bars && !error && (
          <p role="status" className="flex items-center gap-2 rounded-xl border bg-card px-4 py-8 text-sm text-muted-foreground"><CircleNotch size={16} className="animate-spin" /> กำลังโหลดแท่งรายวัน {progress}/{PAIRS.length} เหรียญ</p>
        )}
        {error && (
          <div role="alert" className="flex items-center gap-3 rounded-xl border border-down/40 bg-card px-4 py-3 text-sm">
            <span className="min-w-0 flex-1">โหลดข้อมูลไม่ครบ: {error}</span>
            <button type="button" onClick={() => { setFailed(null); setProgress(0); setAttempt((n) => n + 1); }} className="h-11 shrink-0 rounded-lg border px-4 text-xs font-medium hover:bg-muted">ลองใหม่</button>
          </div>
        )}

        {r && bars && (
          <>
            <section className="space-y-3 rounded-xl border bg-card p-4">
              <h2 className="text-sm font-semibold">เงิน 100 แบ่งเท่ากัน {used.length} เหรียญ ผ่านไป {years} ปี</h2>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
                <Stat label="ถือตามเส้น BTC" value={of100(r.ret)} sub={`เคยร่วง −${r.dd.toFixed(0)}%`} className={toneClass(r.ret)} />
                <Stat label="ถือเฉยๆ ตลอด" value={of100(r.holdRet)} sub={`เคยร่วง −${r.holdDd.toFixed(0)}%`} className={toneClass(r.holdRet)} />
                <Stat label="ซื้อทั้งชุด" value={`${r.buys} ครั้ง`} sub={`ปีละ ${(r.buys / Number(years)).toFixed(1)} ครั้ง`} />
                <Stat label="เวลาที่ถืออยู่" value={`${r.heldPct.toFixed(0)}%`} sub="ที่เหลือเป็นเงินสด" />
              </dl>
              <EquityChart curve={r.curve} benchmark={r.hold} height={170} />
              <p className="flex flex-wrap justify-between gap-x-3 text-[11px] tabular-nums text-muted-foreground">
                <span>{fmtDay(r.time[0])}</span>
                <span className="flex gap-3"><span><span className="mr-1 inline-block h-0.5 w-3 bg-up align-middle" />ตามเส้น BTC</span><span><span className="mr-1 inline-block w-3 border-t border-dashed border-current align-middle" />ถือเฉยๆ</span></span>
                <span>{fmtDay(r.time[r.time.length - 1])}</span>
              </p>
              <YearTable rows={yearRows} />
            </section>

            <section className="space-y-2.5 rounded-xl border bg-card p-4">
              <h2 className="text-sm font-semibold">ถ้าใช้เส้นยาวเท่าอื่น</h2>
              <p className="flex gap-1.5 text-xs leading-snug text-warn">
                <Warning size={14} className="mt-px shrink-0" />
                <span>กฎเดียวกัน แค่เปลี่ยนจำนวนวัน เงิน 100 จบที่ {of100(Math.min(...rets))} ถึง {of100(Math.max(...rets))} แปลว่าผลของเส้นใดเส้นหนึ่งมีโชคปนอยู่มาก อย่าเลือกเส้นที่ดีสุดในอดีต</span>
              </p>
              <ul className="space-y-1">
                {tests!.map(({ length: n, r: t }) => t && (
                  <li key={n}>
                    <button type="button" aria-pressed={n === length} onClick={() => setLength(n)}
                      className={cn("grid h-11 w-full grid-cols-[3.75rem_minmax(0,1fr)_6.5rem] items-center gap-2 rounded-lg px-2 text-left text-xs tabular-nums", n === length ? "bg-primary/10 ring-1 ring-primary" : "hover:bg-muted/50")}>
                      <span className={cn(n === length && "font-semibold")}>{n} วัน</span>
                      <span className="relative block h-3">
                        <span className={cn("absolute inset-y-0 left-0 rounded-r-sm", n === length ? "bg-primary" : "bg-muted-foreground/40")} style={{ width: `${((100 + t.ret) / top) * 100}%` }} />
                        <span className="absolute -inset-y-1 w-px bg-foreground/60" style={{ left: `${(100 / top) * 100}%` }} />
                      </span>
                      <span className="text-right"><b className="text-sm">{of100(t.ret)}</b> <span className="text-[11px] text-muted-foreground">ร่วง −{t.dd.toFixed(0)}%</span></span>
                    </button>
                  </li>
                ))}
              </ul>
              <p className="text-xs leading-snug text-muted-foreground">ขีดตั้งคือเงินต้น 100 · ได้มากกว่าถือเฉยๆ ({of100(r.holdRet)}) {better} จาก {rets.length} เส้น · แตะเพื่อดูเส้นนั้น</p>
            </section>
          </>
        )}

        {bars && (
          <section className="space-y-2.5 rounded-xl border bg-card p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">เหรียญในชุด {used.length}</h2>
              {picked.length < PAIRS.length && <button type="button" onClick={() => setPicked(PAIRS)} className="h-9 px-2 text-xs font-medium text-primary">เลือกทั้งหมด</button>}
            </div>
            <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-7">
              {PAIRS.map((p) => {
                const gone = bars.dropped.includes(p);
                const on = !gone && picked.includes(p);
                return (
                  <button key={p} type="button" aria-pressed={on} disabled={gone} onClick={() => toggle(p)}
                    className={cn("h-11 rounded-lg border text-xs", on ? "border-primary bg-primary/10 font-semibold" : "text-muted-foreground hover:bg-muted/50", gone && "line-through opacity-50")}>{coinText(p)}</button>
                );
              })}
            </div>
            <p className="text-xs leading-snug text-muted-foreground">
              ต้องมีอย่างน้อย {HOLD_MIN_COINS} เหรียญ{bars.dropped.length > 0 && ` · ตัดออก ${bars.dropped.map(coinText).join(", ")} เพราะข้อมูลไม่ครบช่วงนี้`}
            </p>
          </section>
        )}

        {used.length >= HOLD_MIN_COINS && (
          <section className="space-y-2 rounded-xl border bg-card p-4">
            <h2 className="text-sm font-semibold">ให้เตือนเมื่อ BTC ข้ามเส้น</h2>
            <p className="text-xs leading-relaxed text-muted-foreground">server ดูราคาปิดของ BTC วันละครั้งตอน 7 โมงเช้า วันที่ข้ามเส้นจะเตือนครั้งเดียวว่าให้ซื้อหรือขายทั้งชุด คุณกดซื้อขายเอง บอทไม่ทำให้</p>
            <Link href={`/alerts?hold=${length}&coins=${used.join(",")}`} className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground">
              <BellRinging size={16} /> ตั้งแจ้งเตือน เส้น {length} วัน {used.length} เหรียญ
            </Link>
          </section>
        )}

        <p className="text-xs leading-relaxed text-muted-foreground">
          คิดจากซื้อขายที่ราคาปิดของวันที่ข้ามเส้น แบ่งเงินเท่ากันใหม่ทุกครั้งที่ซื้อ ร่วงหนักสุดวัดจากยอดสิ้นวัน ระหว่างวันอาจลึกกว่านี้ · เหรียญในชุดคือเหรียญที่ยังอยู่รอดถึงวันนี้ ผลจริงของคนที่เลือกเหรียญเมื่อ {years} ปีก่อนจึงมักแย่กว่านี้ · ผลย้อนหลังไม่ได้บอกอนาคต
        </p>
      </main>
    </div>
  );
}
