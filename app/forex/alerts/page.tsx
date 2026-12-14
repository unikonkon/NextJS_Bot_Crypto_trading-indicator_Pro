"use client";

/**
 * Forex signal alerts — the strategies the server follows on currency pairs (added from /forex), what each
 * holds now, the alerts that were sent and what the data key has used. Notifications go to the same devices
 * and Telegram chats as the crypto alerts; those are managed on /alerts.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { BellRinging, CaretDown, CircleNotch, Funnel, Gauge, Moon, Pause, Play, SignOut, Trash, TrendDown, TrendUp, Warning, XCircle } from "@phosphor-icons/react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { normalizeHtf } from "@/lib/engine/htf";
import { getIndicator } from "@/lib/engine/registry";
import { HTF_LABELS, type Side } from "@/lib/engine/types";
import { buildHistory, pnlPct, totalsOf, type HistoryRow } from "@/lib/alerts/history";
import type { FxTickResult, FxView } from "@/lib/forex/alerts";
import { FX_MAX_WATCHES, FX_TF_MINUTES, type FxTf } from "@/lib/forex/bars";
import { FX_PAIRS, fmtFx, fmtPips, fxPair, type FxPair } from "@/lib/forex/pairs";
import type { FxUsage } from "@/lib/forex/twelve";
import { SchedulerStrip, useNow } from "@/app/alerts/ui/setup";
import { fmtPct, toneClass } from "@/app/klines/lib/format";
import { Empty, Notice, Section, fmtCountdown, fmtTime } from "@/app/trading/Binance/ui/parts";
import { FxError, fxAlertsCall, readKey, writeKey } from "../lib/client";
import { FxNav, Unlock } from "../ui/fields";

type Watch = FxView["watches"][number];

const REFRESH_MS = 30_000;
/** Free plan of the data provider */
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const short = (ts: number) => fmtTime(ts).replace(/:\d\d$/, "");
const pairOf = (symbolOrId: string): FxPair | undefined => fxPair(symbolOrId) ?? FX_PAIRS.find((p) => p.symbol === symbolOrId);
const pipsOf = (side: Side, entry: number, exit: number, pair: FxPair) => (side === "long" ? exit - entry : entry - exit) / pair.pip;

/** Evaluations of a timeframe in one trading day */
const evalsPerDay = (interval: string) => 1440 / (FX_TF_MINUTES[interval as FxTf] ?? 60);

function WatchCard({ w, now, busy, onPause, onRemove }: { w: Watch; now: number; busy: string | null; onPause: (paused: boolean) => void; onRemove: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);

  const s = w.state;
  const p = w.preset;
  const pair = pairOf(p.symbol);
  const htf = normalizeHtf(p.config.htf);
  const side = !w.paused && s?.primed ? s.target : null;
  const failing = !w.paused && !!s?.error;
  const total = s?.stats ?? null;
  // From the entry alert when there was one, else from where the strategy itself entered
  const from = side ? s?.entry ?? s?.since ?? null : null;
  const openPct = side && from && s?.lastClose ? pnlPct(side, from.price, s.lastClose) : null;
  const openPips = side && from && s?.lastClose && pair ? pipsOf(side, from.price, s.lastClose, pair) : null;
  const price = (v: number) => (pair ? fmtFx(v, pair) : String(v));

  return (
    <li className={cn("rounded-lg border bg-background", side === "long" ? "border-up/40" : side === "short" ? "border-down/40" : "")}>
      <div className="flex items-start gap-3 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold">{getIndicator(p.indicatorId)?.name ?? p.indicatorName}</p>
          <p className="text-[10px] text-muted-foreground">
            <b className="text-foreground">{pair?.symbol ?? p.symbol}</b> · {p.interval}
            {htf.enabled && <> · <Funnel size={10} className="inline" /> {getIndicator(htf.indicator)?.name ?? htf.indicator} {HTF_LABELS[htf.interval]}</>}
          </p>
        </div>
        <div className="shrink-0 text-right">
          {w.paused ? (
            <p className="text-xs font-semibold text-muted-foreground">พักอยู่</p>
          ) : !s?.primed ? (
            <p className="flex items-center justify-end gap-1 text-xs text-muted-foreground">{!failing && <CircleNotch size={12} className="animate-spin" />} {failing ? "ยังตรวจไม่ได้" : "รอตรวจรอบแรก"}</p>
          ) : (
            <>
              <p className={cn("flex items-center justify-end gap-1 text-sm font-bold", side === "long" ? "text-up" : side === "short" ? "text-down" : "text-muted-foreground")}>
                {side === "long" ? <TrendUp size={15} weight="bold" /> : side === "short" ? <TrendDown size={15} weight="bold" /> : null}
                {side === "long" ? "ถือ Long" : side === "short" ? "ถือ Short" : "ว่าง · รอสัญญาณ"}
              </p>
              {openPips !== null && openPct !== null && Number.isFinite(openPct) && (
                <p className={cn("text-xs font-semibold tabular-nums", toneClass(openPct))}>{fmtPips(openPips)} pip <span className="font-normal">({fmtPct(openPct)})</span></p>
              )}
              {side && from && <p className="text-[10px] tabular-nums text-muted-foreground">ตั้งแต่ {short(from.time)} ที่ {price(from.price)}</p>}
            </>
          )}
        </div>
      </div>

      {failing && (
        <p className="flex gap-1.5 border-t border-dashed px-3 py-1.5 text-[10px] leading-snug text-warn">
          <Warning size={12} className="mt-px shrink-0" /> {s!.fails > 0 ? `ตรวจไม่สำเร็จ ${s!.fails} รอบติดกัน: ` : ""}{s!.error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-dashed px-3 py-1.5 text-[10px] tabular-nums text-muted-foreground">
        {total && total.trades > 0 && (
          <span title="ผลรวมของทุกไม้ที่ปิดด้วยแจ้งเตือน ตั้งแต่เริ่มเฝ้า · นับจากราคาในแจ้งเตือน ทุกไม้ขนาดเท่ากัน ยังไม่หักต้นทุน">
            รวมตั้งแต่เริ่มเฝ้า <b className={cn("text-[11px]", toneClass(total.pct))}>{fmtPct(total.pct)}</b> · {total.trades} ไม้ ชนะ {total.wins}
          </span>
        )}
        {!w.paused && s?.primed && (
          <>
            {s.lastClose !== null && <span>ราคาปิดล่าสุด <b className="text-foreground">{price(s.lastClose)}</b></span>}
            <span>{s.nextBarAt > now ? `แท่งถัดไปปิดใน ${fmtCountdown(s.nextBarAt - now)}` : "แท่งเพิ่งปิด · รอ server ตรวจ"}</span>
            {!!s.credits && <span>ใช้ข้อมูล {s.credits} ครั้งต่อการตรวจ</span>}
          </>
        )}
        {w.paused && <span>ไม่ตรวจและไม่แจ้งเตือนจนกว่าจะกดเฝ้าต่อ</span>}
        <span className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="xs" onClick={() => onPause(!w.paused)} disabled={!!busy}>
            {busy === `pause:${w.id}` ? <CircleNotch size={11} className="animate-spin" /> : w.paused ? <Play size={11} /> : <Pause size={11} />} {w.paused ? "เฝ้าต่อ" : "พัก"}
          </Button>
          <Button variant={armed ? "destructive" : "ghost"} size="xs" onClick={() => (armed ? onRemove() : setArmed(true))} disabled={!!busy}
            aria-label={armed ? "ยืนยันเลิกเฝ้า" : "เลิกเฝ้ากลยุทธ์นี้"}>
            {busy === `rm:${w.id}` ? <CircleNotch size={11} className="animate-spin" /> : <Trash size={11} />} {armed ? "ลบ?" : "ลบ"}
          </Button>
        </span>
      </div>
    </li>
  );
}

function HistoryItem({ r }: { r: HistoryRow }) {
  const [open, setOpen] = useState(false);
  const sig = r.sig;
  const pair = sig ? pairOf(sig.symbol) : undefined;
  const to = sig?.to ?? null;
  const done = r.closed && r.closed.pnlPct !== null && r.closed.entryPrice !== null ? r.closed : null;
  const pips = done && pair && sig ? pipsOf(done.side, done.entryPrice!, sig.price, pair) : null;
  const o = r.opened;
  return (
    <li>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-muted/40">
        <span className={cn("grid size-9 shrink-0 place-items-center rounded-lg",
          r.log.kind === "error" ? "bg-warn/15 text-warn" : to === "long" ? "bg-up/15 text-up" : to === "short" ? "bg-down/15 text-down" : "bg-muted text-muted-foreground")}>
          {r.log.kind === "error" ? <Warning size={16} /> : to === "long" ? <TrendUp size={16} weight="bold" /> : to === "short" ? <TrendDown size={16} weight="bold" /> : <SignOut size={16} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-semibold leading-snug">{r.log.title}</span>
          <span className="block truncate text-[10px] text-muted-foreground">{r.tags?.name}{sig && pair && <> · ที่ {fmtFx(sig.price, pair)}</>}</span>
          <span className="block text-[10px] tabular-nums text-muted-foreground">{fmtTime(r.log.time)}</span>
        </span>
        <span className="shrink-0 text-right">
          {done ? (
            <>
              <b className={cn("block text-xs tabular-nums", toneClass(done.pnlPct!))}>{pips !== null ? `${fmtPips(pips)} pip` : fmtPct(done.pnlPct!)}</b>
              <span className="block text-[10px] text-muted-foreground">ไม้ที่ปิด {fmtPct(done.pnlPct!)}</span>
            </>
          ) : o?.status === "open" ? (
            <>
              {o.pnlPct !== null && <b className={cn("block text-xs tabular-nums", toneClass(o.pnlPct))}>{fmtPct(o.pnlPct)}</b>}
              <span className="block text-[10px] text-muted-foreground">ถืออยู่</span>
            </>
          ) : o?.status === "untracked" ? (
            <span className="block text-[10px] text-muted-foreground">ไม่ได้ตามต่อ</span>
          ) : null}
        </span>
        <CaretDown size={13} className={cn("shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="space-y-1 border-t border-dashed bg-muted/20 px-3 py-2.5 text-[11px] leading-relaxed">
          <p className="whitespace-pre-line text-muted-foreground">{r.log.body}</p>
          {done && done.entryTime !== null && pair && (
            <p className="tabular-nums">เข้า {short(done.entryTime)} ที่ {fmtFx(done.entryPrice!, pair)} → ออกที่ {sig ? fmtFx(sig.price, pair) : "—"}</p>
          )}
          <p className="text-[10px] text-muted-foreground">ส่งถึง {r.log.sent.push} เครื่อง · {r.log.sent.telegram} แชท{r.log.sent.failed > 0 && <span className="text-warn"> · ไม่สำเร็จ {r.log.sent.failed}</span>}</p>
        </div>
      )}
    </li>
  );
}

const PAGE = 12;

function History({ view }: { view: FxView }) {
  const [shown, setShown] = useState(PAGE);
  const history = useMemo(() => buildHistory(view.log, view.watches, (w) => w.state?.lastClose ?? null), [view.log, view.watches]);
  const totals = useMemo(() => totalsOf(history.rows), [history]);
  if (!history.rows.length) {
    return <Empty icon={<BellRinging size={22} />} title="ยังไม่มีแจ้งเตือน">แจ้งเตือนจะมาเมื่อกลยุทธ์ที่เฝ้าอยู่เข้าไม้ ปิดไม้ หรือกลับด้าน</Empty>;
  }
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-3 gap-px overflow-clip rounded-lg border bg-border text-center">
        <div className="bg-card px-2 py-2"><dt className="text-[10px] text-muted-foreground">ถืออยู่ {totals.open} ไม้</dt><dd className={cn("text-sm font-semibold tabular-nums", totals.openPct !== null && toneClass(totals.openPct))}>{totals.openPct !== null ? fmtPct(totals.openPct) : "—"}</dd></div>
        <div className="bg-card px-2 py-2"><dt className="text-[10px] text-muted-foreground">ปิดแล้ว {totals.closed} ไม้</dt><dd className={cn("text-sm font-semibold tabular-nums", totals.closed > 0 && toneClass(totals.closedPct))}>{totals.closed ? fmtPct(totals.closedPct) : "—"}</dd></div>
        <div className="bg-card px-2 py-2"><dt className="text-[10px] text-muted-foreground">ชนะ</dt><dd className="text-sm font-semibold tabular-nums">{totals.closed ? `${totals.wins} / ${totals.closed}` : "—"}</dd></div>
      </dl>
      <ul className="divide-y overflow-clip rounded-lg border">
        {history.rows.slice(0, shown).map((r) => <HistoryItem key={r.log.id} r={r} />)}
      </ul>
      {history.rows.length > shown && (
        <Button variant="outline" size="lg" className="w-full" onClick={() => setShown((v) => v + PAGE)}>แสดงอีก ({history.rows.length - shown})</Button>
      )}
      <p className="text-[10px] leading-snug text-muted-foreground">ผลนับจากราคาในแจ้งเตือนถึงแจ้งเตือน ทุกไม้ขนาดเท่ากัน ยังไม่หัก spread และ swap · ไม้ที่ถืออยู่คิดจากราคาปิดแท่งล่าสุดที่ server ตรวจ</p>
    </div>
  );
}

function Quota({ view, usage, busy, onLoad }: { view: FxView; usage: FxUsage | null; busy: boolean; onLoad: () => void }) {
  const active = view.watches.filter((w) => !w.paused);
  // Measured per evaluation; a strategy not evaluated yet counts 2
  const perDay = active.reduce((sum, w) => sum + (w.state?.credits ?? 2) * evalsPerDay(w.preset.interval), 0);
  const dayLimit = view.usage.limit;
  const pct = (perDay / dayLimit) * 100;
  const used = view.usage.used;
  const usedTone = used >= dayLimit * 0.9 ? "text-down" : used >= dayLimit * 0.7 ? "text-warn" : "text-foreground";
  const tone = pct >= 100 ? "text-down" : pct >= 70 ? "text-warn" : "text-foreground";
  return (
    <details className="group rounded-xl border bg-card">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-semibold hover:bg-muted/40">
        <Gauge size={16} className="text-muted-foreground" />
        โควตาข้อมูล forex
        <span className="ml-auto text-[10px] font-normal text-muted-foreground">
          วันนี้ใช้ <b className={cn("tabular-nums", usedTone)}>{used.toLocaleString()} / {dayLimit.toLocaleString()}</b> · <span className={cn("max-sm:hidden", pct >= 70 && tone)}>แจ้งเตือนใช้ราว {Math.round(pct)}% ต่อวัน · </span><span className="group-open:hidden">แสดง</span><span className="hidden group-open:inline">ซ่อน</span>
        </span>
      </summary>
      <div className="space-y-2.5 border-t px-4 py-3 text-[11px] leading-relaxed text-muted-foreground">
        <p>
          วันนี้ใช้ไปแล้ว <b className={cn("tabular-nums", usedTone)}>{used.toLocaleString()} / {dayLimit.toLocaleString()} ครั้ง</b> (เหลือ {Math.max(0, dayLimit - used).toLocaleString()}) ·{" "}
          {view.usage.syncedAt ? `ยอดจริงจาก Twelve Data เมื่อ ${fmtTime(view.usage.syncedAt)} บวกที่แอปดึงหลังจากนั้น` : "นับจากที่ server นี้ดึง ทั้งรอบแจ้งเตือนและหน้ากราฟ"}
        </p>
        <p>
          แผนฟรีของ Twelve Data ให้ <b className="text-foreground">{dayLimit} ครั้งต่อวัน</b> และ 8 ครั้งต่อนาที เริ่มนับใหม่ 07:00 น. ·
          {" "}{active.length} กลยุทธ์ที่เฝ้าอยู่ใช้ราว <b className={tone}>{Math.round(perDay).toLocaleString()} ครั้ง</b> ต่อวันทำการ (ที่เหลือใช้กับการเปิดกราฟและทดสอบ)
        </p>
        {active.length > 0 && (
          <ul className="divide-y rounded-md border">
            {active.map((w) => (
              <li key={w.id} className="flex items-center justify-between gap-3 px-3 py-1.5">
                <span className="min-w-0 truncate"><b className="text-foreground">{pairOf(w.preset.symbol)?.symbol ?? w.preset.symbol} {w.preset.interval}</b> · {getIndicator(w.preset.indicatorId)?.name ?? w.preset.indicatorName}</span>
                <span className="shrink-0 tabular-nums">{w.state?.credits ?? "~2"} × {evalsPerDay(w.preset.interval)} = <b className="text-foreground">{Math.round((w.state?.credits ?? 2) * evalsPerDay(w.preset.interval))}</b></span>
              </li>
            ))}
          </ul>
        )}
        {pct >= 70 && <p className="text-warn">ใกล้เต็มโควตา — เมื่อหมด การตรวจจะหยุดจนถึง 07:00 น. ให้ลดกลยุทธ์ที่ timeframe เล็ก</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={onLoad} disabled={busy}>{busy && <CircleNotch size={12} className="animate-spin" />} ตรวจยอดจริงกับ Twelve Data</Button>
          <span className="tabular-nums">{usage ? <>ยอดจริง <b className="text-foreground">{usage.dayUsed.toLocaleString()} / {usage.dayLimit.toLocaleString()}</b> ครั้งวันนี้ · นาทีนี้ {usage.minuteUsed} / {usage.minuteLimit}</> : "ใช้โควตา 1 ครั้ง"}</span>
        </div>
        <ul className="list-disc space-y-1 pl-4">
          <li>กลยุทธ์ถูกตรวจเมื่อแท่งของมันปิด — timeframe เล็กถูกตรวจบ่อยกว่า จึงใช้โควตามากกว่า</li>
          <li>ถ้าหลายกลยุทธ์ครบรอบพร้อมกันจนเกิน 8 ครั้งต่อนาที ตัวที่เหลือจะถูกตรวจในนาทีถัดไป</li>
          <li>ช่วงตลาดปิด (เสาร์–อาทิตย์) server ไม่ตรวจและไม่ใช้โควตา</li>
        </ul>
      </div>
    </details>
  );
}

export default function ForexAlertsPage() {
  const now = useNow();
  /** null = not read yet · "" = no password on this device */
  const [key, setKey] = useState<string | null>(null);
  const [view, setView] = useState<FxView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [usage, setUsage] = useState<FxUsage | null>(null);
  const [checked, setChecked] = useState<FxTickResult | null>(null);

  /** One call to the server; the answer always carries the fresh page */
  const run = useCallback(async <T,>(id: string, action: string, body?: Record<string, unknown>, withKey?: string): Promise<(T & { view: FxView }) | null> => {
    const k = withKey ?? key;
    if (!k) return null;
    setBusy(id);
    setError(null);
    try {
      const r = await fxAlertsCall<T>(k, action, body);
      setView(r.view);
      return r;
    } catch (err) {
      if (err instanceof FxError && err.status === 401) {
        writeKey(null);
        setKey("");
        setView(null);
        setError("รหัสผ่านไม่ถูกต้อง");
      } else {
        setError(errText(err));
      }
      return null;
    } finally {
      setBusy(null);
    }
  }, [key]);

  // Start: the password this device remembers
  useEffect(() => {
    const stored = readKey();
    const t = setTimeout(() => {
      setKey(stored);
      if (stored) void run("load", "view", undefined, stored);
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  }, []);

  const unlock = async (password: string) => {
    const r = await run("unlock", "view", undefined, password);
    if (r) {
      writeKey(password);
      setKey(password);
    }
  };

  // Keep the page fresh while it is on screen
  const ready = !!view && !!key;
  useEffect(() => {
    if (!ready || !key) return;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      void fxAlertsCall(key, "view").then((r) => setView(r.view)).catch(() => undefined);
    };
    const t = setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [ready, key]);

  const channels = view ? view.channels.push + view.channels.telegram : 0;

  return (
    <div className="min-h-[calc(100dvh-var(--shell))] bg-background text-foreground">
      <PageHeader className="max-w-3xl" title="แจ้งเตือน Forex"
        sub={view ? `server เฝ้าอยู่ ${view.watches.length} / ${FX_MAX_WATCHES} กลยุทธ์ · ${view.marketOpen ? "ตลาดเปิด" : "ตลาดปิด"}` : "server เฝ้ากลยุทธ์บนคู่เงินแล้วแจ้งเข้าเครื่อง / Telegram"}>
        <FxNav current="alerts" alerts={view?.watches.length} />
      </PageHeader>

      <main className="mx-auto max-w-3xl space-y-4 px-3 py-4 lg:px-4">
        {key === null || (key && !view && busy === "load") ? (
          <div className="flex items-center gap-2 rounded-lg border px-3 py-6 text-xs text-muted-foreground"><CircleNotch size={14} className="animate-spin" /> กำลังโหลด…</div>
        ) : !view ? (
          <>
            {error && key !== "" && <Notice tone="danger">{error}</Notice>}
            {key === "" ? <Unlock busy={busy === "unlock"} error={error} onSubmit={(p) => void unlock(p)} />
              : <Button variant="outline" size="lg" onClick={() => void run("load", "view")}>ลองใหม่</Button>}
          </>
        ) : (
          <>
            {error && <Notice tone="danger">{error}</Notice>}

            <SchedulerStrip tick={view.tick} now={now} busy={busy === "check"}
              onCheck={() => void run<{ tick: FxTickResult }>("check", "check-now").then((r) => r && setChecked(r.tick))} />
            {checked && (
              <p className="-mt-2 px-1 text-[10px] text-muted-foreground">
                ตรวจแล้ว {checked.checked} จาก {checked.due} กลยุทธ์{checked.events > 0 && ` · ส่งแจ้งเตือน ${checked.events} รายการ`}
                {checked.limited && <span className="text-warn"> · โควตาข้อมูลของนาทีนี้หมด ที่เหลือจะตรวจในรอบถัดไป</span>}
                {checked.busy && <span className="text-warn"> · มีรอบตรวจอื่นทำงานอยู่ ลองใหม่อีกครั้ง</span>}
              </p>
            )}

            {!view.marketOpen && (
              <div className="flex items-center gap-2.5 rounded-lg border bg-card px-3 py-2.5 text-[11px] text-muted-foreground">
                <Moon size={15} className="shrink-0" />
                <p>ตลาด forex ปิด — เปิดอีกครั้ง <b className="text-foreground">{new Date(view.opensAt).toLocaleString("th-TH", { weekday: "long", hour: "2-digit", minute: "2-digit" })}</b> ระหว่างนี้ server ไม่ตรวจและไม่มีแจ้งเตือน</p>
              </div>
            )}

            {channels === 0 ? (
              <Notice tone="warn" title="ยังไม่มีช่องทางรับแจ้งเตือน">
                เปิดรับ Web Push ของเครื่องนี้หรือเชื่อม Telegram ที่หน้า <Link href="/alerts" className="font-medium text-foreground underline underline-offset-2">แจ้งเตือน</Link> — forex ใช้ช่องทางชุดเดียวกัน
              </Notice>
            ) : (
              <p className="px-1 text-[11px] text-muted-foreground">
                ส่งถึง <b className="text-foreground">{view.channels.push} เครื่อง</b> (Web Push){view.channels.telegram > 0 && <> และ <b className="text-foreground">{view.channels.telegram} แชท</b> Telegram</>} · จัดการที่หน้า <Link href="/alerts" className="underline underline-offset-2 hover:text-foreground">แจ้งเตือน</Link>
              </p>
            )}

            <Section title="กลยุทธ์ที่ server เฝ้า" desc={`สูงสุด ${FX_MAX_WATCHES} กลยุทธ์ · ตรวจเมื่อแท่งปิด แจ้งเมื่อเข้า / ปิด / กลับด้าน`}
              action={<Link href="/forex" className="shrink-0 rounded-md border px-2.5 py-1.5 text-xs font-medium hover:bg-muted">+ เพิ่มจากหน้ากราฟ</Link>}>
              {view.watches.length === 0 ? (
                <Empty icon={<BellRinging size={22} />} title="ยังไม่ได้เฝ้ากลยุทธ์ไหน">
                  ไปที่หน้า <Link href="/forex" className="font-medium text-foreground underline underline-offset-2">กราฟ / ทดสอบ</Link> ตั้งกลยุทธ์ที่ต้องการ แล้วกด “ให้ server เฝ้าและแจ้งเตือน”
                </Empty>
              ) : (
                <ul className="space-y-2">
                  {view.watches.map((w) => (
                    <WatchCard key={w.id} w={w} now={now} busy={busy}
                      onPause={(paused) => void run(`pause:${w.id}`, "watch-pause", { id: w.id, paused })}
                      onRemove={() => void run(`rm:${w.id}`, "watch-remove", { id: w.id })} />
                  ))}
                </ul>
              )}
            </Section>

            <Section title="แจ้งเตือนล่าสุด" desc="แตะรายการเพื่อดูข้อความเต็มและผลของไม้">
              <History view={view} />
            </Section>

            <Quota view={view} usage={usage} busy={busy === "usage"}
              onLoad={() => void run<{ usage: FxUsage }>("usage", "usage").then((r) => r && setUsage(r.usage))} />

            <p className="flex items-start gap-1.5 px-1 text-[10px] leading-snug text-muted-foreground">
              <XCircle size={12} className="mt-px shrink-0" /> หน้านี้ไม่ส่งคำสั่งซื้อขาย — เป็นการแจ้งว่ากลยุทธ์ทำอะไร ราคามาจาก Twelve Data ซึ่งอาจต่างจากราคาของโบรกเกอร์
            </p>
          </>
        )}
      </main>
    </div>
  );
}
