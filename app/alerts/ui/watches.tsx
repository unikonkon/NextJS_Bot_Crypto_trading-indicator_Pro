"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CircleNotch, Eye, Funnel, Pause, Play, Plus, Trash, TrendDown, TrendUp, Warning } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { getIndicator } from "@/lib/engine/registry";
import { normalizeHtf } from "@/lib/engine/htf";
import { extrasText } from "@/lib/engine/labels";
import { HTF_LABELS } from "@/lib/engine/types";
import { INTERVAL_MINUTES } from "@/lib/types/kline";
import type { BotPreset } from "@/lib/trading/presets";
import { presetBlocker, presetDirection } from "@/lib/trading/live";
import { pnlPct } from "@/lib/alerts/history";
import { cpuPctOf } from "@/lib/alerts/quota";
import { MAX_WATCHES, type AlertMarket, type AlertsView } from "@/lib/alerts/types";
import { fmtPct, fmtPrice, toneClass } from "@/app/klines/lib/format";
import { Empty, Section, fmtCountdown, fmtTime } from "@/app/trading/Binance/ui/parts";

type Watch = AlertsView["watches"][number];

const MODE_TEXT = { long: "Long อย่างเดียว", short: "Short อย่างเดียว", both: "Long + Short" } as const;
/** Timeframes below this take a noticeable share of the free CPU quota (lib/alerts/quota) */
const HEAVY_BELOW_MIN = 5;

const sameSetup = (w: Watch, p: BotPreset) =>
  w.preset.indicatorId === p.indicatorId && w.preset.symbol === p.symbol && w.preset.interval === p.interval
  && JSON.stringify(w.preset.params) === JSON.stringify(p.params) && JSON.stringify(w.preset.config) === JSON.stringify(p.config);

function nameOf(p: BotPreset): string {
  return getIndicator(p.indicatorId)?.name ?? p.indicatorName;
}

function WatchCard({ w, now, busy, price, onPause, onRemove }: {
  w: Watch; now: number; busy: string | null;
  /** Latest price of the symbol (null while unknown) */
  price: number | null;
  onPause: (paused: boolean) => void; onRemove: () => void;
}) {
  const s = w.state;
  const p = w.preset;
  const htf = normalizeHtf(p.config.htf);
  const side = !w.paused && s?.primed ? s.target : null;
  const failing = !w.paused && !!s?.error;
  /** Positions closed by an alert since the watch was added (the same numbers the notifications carry) */
  const total = s?.stats ?? null;
  /** What the held position makes at the latest price, from the strategy's own entry */
  const openPct = side && s?.since && price !== null ? pnlPct(side, s.since.price, price) : null;
  return (
    <li className={cn("border bg-background", side === "long" ? "border-up/40" : side === "short" ? "border-down/40" : "")}>
      <div className="flex items-start gap-3 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold">{nameOf(p)}</p>
          <p className="text-[10px] text-muted-foreground">
            <b className="text-foreground">{p.symbol}</b> · {p.interval} · {w.market === "spot" ? "Spot (เฉพาะ Long)" : "Futures"}
            {htf.enabled && <> · <Funnel size={10} className="inline" /> {getIndicator(htf.indicator)?.name ?? htf.indicator} {HTF_LABELS[htf.interval]}</>}
            {extrasText(p.config).map((x) => ` · ${x}`)}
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
                {openPct !== null && Number.isFinite(openPct) && <span className={cn("ml-1.5 tabular-nums", toneClass(openPct))}>{fmtPct(openPct)}</span>}
              </p>
              {side && s.since && <p className="text-[10px] tabular-nums text-muted-foreground">ตั้งแต่ {fmtTime(s.since.time).replace(/:\d\d$/, "")} ที่ {fmtPrice(s.since.price)}</p>}
            </>
          )}
        </div>
      </div>

      {failing && (
        <p className="flex gap-1.5 border-t border-dashed px-3 py-1.5 text-[10px] leading-snug text-warn">
          <Warning size={12} className="mt-px shrink-0" /> ตรวจไม่สำเร็จ {s!.fails} รอบติดกัน: {s!.error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-dashed px-3 py-1.5 text-[10px] tabular-nums text-muted-foreground">
        {total && total.trades > 0 && (
          <span title="ผลรวมของทุกไม้ที่ปิดด้วยแจ้งเตือน ตั้งแต่เริ่มเฝ้ากลยุทธ์นี้ · นับจากราคาในแจ้งเตือน ทุกไม้ขนาดเท่ากัน ยังไม่หักค่าธรรมเนียม">
            รวมตั้งแต่เริ่มเฝ้า <b className={cn("text-[11px]", toneClass(total.pct))}>{fmtPct(total.pct)}</b> · {total.trades} ไม้ ชนะ {total.wins}
          </span>
        )}
        {!w.paused && s?.primed && (
          <>
            {s.lastClose !== null && <span>ราคาปิดล่าสุด <b className="text-foreground">{fmtPrice(s.lastClose)}</b></span>}
            <span>{s.nextBarAt > now ? `แท่งถัดไปปิดใน ${fmtCountdown(s.nextBarAt - now)}` : "แท่งเพิ่งปิด · รอ server ตรวจ"}</span>
          </>
        )}
        {w.paused && <span>ไม่ตรวจและไม่แจ้งเตือนจนกว่าจะกดเฝ้าต่อ</span>}
        <span className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="xs" onClick={() => onPause(!w.paused)} disabled={!!busy}>
            {busy === `pause:${w.id}` ? <CircleNotch size={11} className="animate-spin" /> : w.paused ? <Play size={11} /> : <Pause size={11} />} {w.paused ? "เฝ้าต่อ" : "พัก"}
          </Button>
          <Button variant="ghost" size="xs" onClick={onRemove} disabled={!!busy} aria-label={`เลิกเฝ้า ${nameOf(p)} ${p.symbol}`}>
            {busy === `rm:${w.id}` ? <CircleNotch size={11} className="animate-spin" /> : <Trash size={11} />} ลบ
          </Button>
        </span>
      </div>
    </li>
  );
}

/** Two taps to delete: the first arms the button for a few seconds */
function DeletePreset({ name, inUse, onDelete }: { name: string; inUse: boolean; onDelete: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      type="button"
      disabled={inUse}
      onClick={() => (armed ? onDelete() : setArmed(true))}
      title={inUse ? "บอทในแท็บบอท เลือกกลยุทธ์นี้อยู่ — เปลี่ยนที่นั่นก่อนจึงลบได้" : "ลบออกจากรายการในเครื่องนี้"}
      aria-label={armed ? `ยืนยันลบ ${name}` : `ลบ ${name} ออกจากรายการ`}
      className={cn(
        "inline-flex h-8 shrink-0 items-center justify-center gap-1 border text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40",
        armed ? "border-down bg-down px-2 text-white" : "w-8 border-transparent text-muted-foreground hover:border-border hover:text-down",
      )}
    >
      <Trash size={13} />{armed && "ลบ?"}
    </button>
  );
}

function PresetRow({ p, market, watched, full, busy, botUses, onAdd, onDelete }: {
  p: BotPreset; market: AlertMarket; watched: boolean; full: boolean; busy: string | null; botUses: boolean; onAdd: () => void; onDelete: () => void;
}) {
  const tooSmall = !((INTERVAL_MINUTES[p.interval] ?? 0) >= 1);
  const blocker = tooSmall ? "Timeframe เล็กเกินไป — server ตรวจได้นาทีละครั้ง" : presetBlocker(p, market);
  const heavy = (INTERVAL_MINUTES[p.interval] ?? 60) < HEAVY_BELOW_MIN;
  const b = p.backtest;
  return (
    <li className="flex items-center gap-2 py-2 pl-3 pr-2 sm:gap-3">
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium">{nameOf(p)}</p>
        <p className="text-[10px] text-muted-foreground">
          <b className="text-foreground">{p.symbol}</b> · {p.interval} · {MODE_TEXT[presetDirection(p)]}{extrasText(p.config).map((x) => ` · ${x}`)}
          {b && <> · ทดสอบได้ <span className={toneClass(b.totalReturnPct)}>{fmtPct(b.totalReturnPct)}</span></>}
        </p>
        {blocker && !watched && <p className="text-[10px] leading-snug text-warn">{blocker}</p>}
        {heavy && !blocker && !watched && <p className="text-[10px] leading-snug text-muted-foreground">Timeframe {p.interval} ใช้ Active CPU ของ Vercel ราว {Math.round(cpuPctOf(p.interval))}% ของโควตาฟรี</p>}
        {botUses && <p className="text-[10px] leading-snug text-muted-foreground">บอทในแท็บบอท เลือกกลยุทธ์นี้อยู่</p>}
      </div>
      {watched ? (
        <span className="flex shrink-0 items-center gap-1 text-[10px] font-medium text-up"><Eye size={12} /> เฝ้าอยู่</span>
      ) : (
        <Button size="sm" variant="outline" className="h-8 shrink-0" onClick={onAdd} disabled={!!busy || !!blocker || full}>
          {busy === `add:${p.id}` ? <CircleNotch size={12} className="animate-spin" /> : <Plus size={12} />} เฝ้า
        </Button>
      )}
      <DeletePreset name={`${nameOf(p)} ${p.symbol}`} inUse={botUses} onDelete={onDelete} />
    </li>
  );
}

export function WatchesSection({ view, presets, botPreset, now, busy, initialMarket, highlight, priceOf, onAdd, onDeletePreset, onPause, onRemove }: {
  view: AlertsView;
  /** Strategies sent to the bot from the backtest page (kept on this device) */
  presets: BotPreset[];
  /** Preset the bot on /trading/Binance has selected (cannot be deleted here) */
  botPreset: string | null;
  now: number;
  busy: string | null;
  initialMarket: AlertMarket;
  /** Preset the page was opened for (listed first) */
  highlight: string | null;
  /** Latest price of a watch's symbol (null while unknown) */
  priceOf: (w: Watch) => number | null;
  onAdd: (p: BotPreset, market: AlertMarket) => void;
  /** Removes the preset from this browser only — a watch made from it keeps running */
  onDeletePreset: (id: string) => void;
  onPause: (id: string, paused: boolean) => void;
  onRemove: (id: string) => void;
}) {
  const [market, setMarket] = useState<AlertMarket>(initialMarket);
  const full = view.watches.length >= MAX_WATCHES;
  const list = highlight ? [...presets].sort((a, b) => Number(b.id === highlight) - Number(a.id === highlight)) : presets;

  return (
    <Section step={2} done={view.watches.length > 0} title="กลยุทธ์ที่ให้ server เฝ้า"
      desc="ตรวจทุกครั้งที่แท่งเทียนปิด ด้วยเครื่องคำนวณเดียวกับหน้ากราฟ และบอท — แจ้งเมื่อกลยุทธ์เปลี่ยนสถานะ (เข้า / ปิด / กลับด้าน)">
      <div className="space-y-4">
        {view.watches.length === 0 ? (
          <Empty icon={<Eye size={22} />} title="ยังไม่ได้เฝ้ากลยุทธ์ใด">เลือกจากรายการด้านล่าง</Empty>
        ) : (
          <ul className="space-y-2">
            {view.watches.map((w) => (
              <WatchCard key={w.id} w={w} now={now} busy={busy} price={priceOf(w)} onPause={(v) => onPause(w.id, v)} onRemove={() => onRemove(w.id)} />
            ))}
          </ul>
        )}

        <div>
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-semibold">เพิ่มจากกลยุทธ์ที่ทดสอบแล้ว <span className="font-normal text-muted-foreground">({view.watches.length}/{MAX_WATCHES})</span></p>
            {presets.length > 0 && (
              <Segmented size="sm" className="w-40" value={market} onChange={setMarket} aria-label="ตลาดที่จะเทรดตามสัญญาณ"
                options={[{ value: "spot", label: "Spot" }, { value: "futures", label: "Futures" }]} />
            )}
          </div>
          {presets.length === 0 ? (
            <Empty title="เครื่องนี้ยังไม่มีกลยุทธ์ที่ส่งมา">
              <p>ไปหน้ากราฟ → เลือก indicator และปรับค่าจนพอใจ → กด <b>“ส่งไปบอทเทรด”</b> แล้วกลับมาหน้านี้</p>
              <Link href="/klines" className="mt-3 inline-flex items-center gap-1 border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted">
                ไปหน้ากราฟ <ArrowRight size={12} />
              </Link>
            </Empty>
          ) : (
            <>
              <ul className="max-h-[340px] divide-y overflow-y-auto border">
                {list.map((p) => (
                  <PresetRow key={p.id} p={p} market={market} busy={busy} full={full} botUses={p.id === botPreset}
                    watched={view.watches.some((w) => w.market === market && sameSetup(w, p))}
                    onAdd={() => onAdd(p, market)} onDelete={() => onDeletePreset(p.id)} />
                ))}
              </ul>
              <p className="mt-1.5 text-[10px] leading-relaxed text-muted-foreground">
                {market === "spot" ? "Spot: แจ้งเฉพาะฝั่ง Long — สัญญาณ Short นับเป็น “ปิด / ไม่ถือ”" : "Futures: แจ้งทั้งฝั่ง Long และ Short"}
                {" · "}เพิ่มแล้วจะ<b>ไม่แจ้งทันที</b>ถ้ากลยุทธ์ถือสถานะอยู่แล้ว — รอการเปลี่ยนครั้งถัดไป
                {full && <span className="text-warn"> · ครบ {MAX_WATCHES} รายการแล้ว ลบรายการที่ไม่ใช้ก่อน</span>}
              </p>
              <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">
                <Trash size={10} className="inline" /> ลบ = เอาออกจากรายการในเครื่องนี้ (รวมถึงแท็บบอท) · กลยุทธ์ที่ server เฝ้าอยู่แล้วยังเฝ้าต่อ — เลิกเฝ้าด้วยปุ่ม “ลบ” ด้านบน
              </p>
            </>
          )}
        </div>
      </div>
    </Section>
  );
}
