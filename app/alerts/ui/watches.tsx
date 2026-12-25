"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CircleNotch, Eye, Funnel, Pause, Play, Plus, Trash, TrendDown, TrendUp, Warning } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { sameHold, type BtcHold } from "@/lib/btc-hold";
import { getIndicator } from "@/lib/engine/registry";
import { normalizeHtf } from "@/lib/engine/htf";
import { extrasText } from "@/lib/engine/labels";
import { HTF_LABELS } from "@/lib/engine/types";
import { INTERVAL_MINUTES } from "@/lib/types/kline";
import type { BotPreset } from "@/lib/trading/presets";
import { presetBlocker, presetDirection } from "@/lib/trading/live";
import { pnlPct } from "@/lib/alerts/history";
import { cpuPctOf } from "@/lib/alerts/quota";
import { basketOf, coinsOf, sameCoins, unitViews, type UnitView } from "@/lib/alerts/units";
import { MAX_ALL_COINS, MAX_WATCHES, type AlertMarket, type AlertsView } from "@/lib/alerts/types";
import { fmtDay, fmtPct, fmtPrice, toneClass } from "@/app/klines/lib/format";
import { Empty, Section, fmtCountdown, fmtTime } from "@/app/trading/Binance/ui/parts";

type Watch = AlertsView["watches"][number];

const MODE_TEXT = { long: "Long อย่างเดียว", short: "Short อย่างเดียว", both: "Long + Short" } as const;
/** Timeframes below this take a noticeable share of the free CPU quota (lib/alerts/quota) */
const HEAVY_BELOW_MIN = 5;

const sameSetup = (w: Watch, p: BotPreset) =>
  !w.btcHold &&   w.preset.indicatorId === p.indicatorId && sameCoins(coinsOf(w), basketOf(p).length ? basketOf(p) : [p.symbol]) && w.preset.interval === p.interval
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

const coinText = (symbol: string) => symbol.replace(/USDT$/, "");

/** A whole basket in one card: what every coin holds now, and one pause / remove for all */
function BasketCard({ w, now, busy, priceOf, onPause, onRemove, onRemoveCoin }: {
  w: Watch; now: number; busy: string | null;
  priceOf: (w: UnitView) => number | null;
  onPause: (paused: boolean) => void; onRemove: () => void; onRemoveCoin: (symbol: string) => void;
}) {
  const p = w.preset;
  const htf = normalizeHtf(p.config.htf);
  const units = unitViews(w).map((u) => {
    const side = !w.paused && u.state?.primed ? u.state.target : null;
    const price = side ? priceOf(u) : null;
    return { u, symbol: u.preset.symbol, side, pct: side && u.state?.since && price !== null ? pnlPct(side, u.state.since.price, price) : null };
  });
  const held = units.filter((x) => x.side).length;
  const waiting = w.paused ? 0 : units.filter((x) => !x.u.state?.primed && !x.u.state?.error).length;
  const failing = w.paused ? [] : units.filter((x) => x.u.state?.error);
  const total = units.reduce((t, { u }) => ({ trades: t.trades + (u.state?.stats?.trades ?? 0), wins: t.wins + (u.state?.stats?.wins ?? 0), pct: t.pct + (u.state?.stats?.pct ?? 0) }), { trades: 0, wins: 0, pct: 0 });
  const next = units.reduce((min, { u }) => (u.state?.primed ? Math.min(min, u.state.nextBarAt) : min), Infinity);
  return (
    <li className="border bg-background">
      <div className="flex items-start gap-3 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold">{nameOf(p)}</p>
          <p className="text-[10px] text-muted-foreground">
            <b className="text-foreground">{units.length} เหรียญ</b> · {p.interval} · {w.market === "spot" ? "Spot (เฉพาะ Long)" : "Futures"}
            {htf.enabled && <> · <Funnel size={10} className="inline" /> {getIndicator(htf.indicator)?.name ?? htf.indicator} {HTF_LABELS[htf.interval]}</>}
            {extrasText(p.config).map((x) => ` · ${x}`)}
          </p>
        </div>
        <div className="shrink-0 text-right">
          {w.paused ? <p className="text-xs font-semibold text-muted-foreground">พักอยู่</p> : (
            <>
              <p className="text-sm font-bold tabular-nums">ถือ {held} <span className="font-normal text-muted-foreground">จาก {units.length}</span></p>
              {waiting > 0 && <p className="flex items-center justify-end gap-1 text-[10px] text-muted-foreground"><CircleNotch size={11} className="animate-spin" /> รอตรวจรอบแรก {waiting}</p>}
            </>
          )}
        </div>
      </div>

      <ul className="grid grid-cols-4 gap-1 px-3 pb-2.5 sm:grid-cols-7 lg:grid-cols-10">
        {units.map(({ u, symbol, side, pct }) => (
          <li key={symbol} title={side && u.state?.since ? `ถือ ${side === "long" ? "Long" : "Short"} ตั้งแต่ ${fmtTime(u.state.since.time)} ที่ ${fmtPrice(u.state.since.price)}` : undefined}
            className={cn("border px-1 py-1 text-center text-[11px] leading-tight", side === "long" ? "border-up/40 bg-up/10" : side === "short" ? "border-down/40 bg-down/10" : "text-muted-foreground")}>
            <b className="block truncate font-semibold">{coinText(symbol)}</b>
            <span className={cn("block truncate tabular-nums", pct !== null && Number.isFinite(pct) ? toneClass(pct) : undefined)}>
              {w.paused ? "พัก" : u.state?.error ? "ตรวจไม่ได้" : !u.state?.primed ? "รอ" : side ? (pct !== null && Number.isFinite(pct) ? fmtPct(pct, 1) : side === "long" ? "Long" : "Short") : "ว่าง"}
            </span>
          </li>
        ))}
      </ul>

      {failing.map(({ u, symbol }) => (
        <div key={symbol} className="flex items-center gap-1.5 border-t border-dashed px-3 py-1.5 text-[10px] leading-snug text-warn">
          <Warning size={12} className="shrink-0" />
          <span className="min-w-0 flex-1">{coinText(symbol)} ตรวจไม่สำเร็จ {u.state!.fails} รอบ: {u.state!.error}</span>
          <Button variant="ghost" size="xs" onClick={() => onRemoveCoin(symbol)} disabled={!!busy}>เอาเหรียญนี้ออก</Button>
        </div>
      ))}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-dashed px-3 py-1.5 text-[10px] tabular-nums text-muted-foreground">
        {total.trades > 0 && (
          <span title="แบ่งเงินเท่ากันทุกเหรียญ · นับจากราคาในแจ้งเตือน ยังไม่หักค่าธรรมเนียม">
            รวมทั้งชุดตั้งแต่เริ่มเฝ้า <b className={cn("text-[11px]", toneClass(total.pct))}>{fmtPct(total.pct / units.length)}</b> · {total.trades} ไม้ ชนะ {total.wins}
          </span>
        )}
        {!w.paused && Number.isFinite(next) && <span>{next > now ? `แท่งถัดไปปิดใน ${fmtCountdown(next - now)}` : "แท่งเพิ่งปิด · รอ server ตรวจ"}</span>}
        {w.paused && <span>ไม่ตรวจและไม่แจ้งเตือนจนกว่าจะกดเฝ้าต่อ</span>}
        <span className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="xs" onClick={() => onPause(!w.paused)} disabled={!!busy}>
            {busy === `pause:${w.id}` ? <CircleNotch size={11} className="animate-spin" /> : w.paused ? <Play size={11} /> : <Pause size={11} />} {w.paused ? "เฝ้าต่อ" : "พักทั้งชุด"}
          </Button>
          <Button variant="ghost" size="xs" onClick={onRemove} disabled={!!busy} aria-label={`เลิกเฝ้า ${nameOf(p)} ทั้ง ${units.length} เหรียญ`}>
            {busy === `rm:${w.id}` ? <CircleNotch size={11} className="animate-spin" /> : <Trash size={11} />} ลบทั้งชุด
          </Button>
        </span>
      </div>
    </li>
  );
}

/** The rule for a whole set: which side of its line BTC is on, and so whether the set is to be held */
function HoldCard({ w, now, busy, onPause, onRemove }: {
  w: Watch; now: number; busy: string | null; onPause: (paused: boolean) => void; onRemove: () => void;
}) {
  const s = w.state;
  const { length, coins } = w.btcHold!;
  const primed = !w.paused && !!s?.primed;
  const held = primed && s!.target === "long";
  const failing = !w.paused && !!s?.error;
  return (
    <li className={cn("border bg-background", held && "border-up/40")}>
      <div className="flex items-start gap-3 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold">{w.preset.indicatorName}</p>
          <p className="text-[10px] text-muted-foreground"><b className="text-foreground">{coins.length} เหรียญ</b> · BTC เทียบค่าเฉลี่ย {length} วัน</p>
          <p className="line-clamp-2 text-[10px] leading-snug text-muted-foreground">{coins.map(coinText).join(" ")}</p>
        </div>
        <div className="shrink-0 text-right">
          {w.paused ? <p className="text-xs font-semibold text-muted-foreground">พักอยู่</p>
            : !primed ? <p className="flex items-center justify-end gap-1 text-xs text-muted-foreground">{!failing && <CircleNotch size={12} className="animate-spin" />} {failing ? "ยังตรวจไม่ได้" : "รอตรวจรอบแรก"}</p>
            : (
              <>
                <p className={cn("flex items-center justify-end gap-1 text-sm font-bold", held ? "text-up" : "text-muted-foreground")}>{held && <TrendUp size={15} weight="bold" />}{held ? "ถือทั้งชุด" : "ถือเงินสด"}</p>
                {s!.since && <p className="text-[10px] tabular-nums text-muted-foreground">ตั้งแต่ {fmtDay(s!.since.time)}</p>}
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
        {primed && <span>{s!.nextBarAt > now ? `ตรวจอีกครั้งใน ${fmtCountdown(s!.nextBarAt - now)}` : "วันเพิ่งปิด · รอ server ตรวจ"}</span>}
        {w.paused && <span>ไม่ตรวจและไม่แจ้งเตือนจนกว่าจะกดเฝ้าต่อ</span>}
        <span className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="xs" onClick={() => onPause(!w.paused)} disabled={!!busy}>
            {busy === `pause:${w.id}` ? <CircleNotch size={11} className="animate-spin" /> : w.paused ? <Play size={11} /> : <Pause size={11} />} {w.paused ? "เฝ้าต่อ" : "พัก"}
          </Button>
          <Button variant="ghost" size="xs" onClick={onRemove} disabled={!!busy} aria-label={`เลิกเฝ้า ${w.preset.indicatorName} ${length} วัน`}>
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

function PresetRow({ p, market, watched, full, room, busy, botUses, onAdd, onDelete }: {
  p: BotPreset; market: AlertMarket; watched: boolean; full: boolean;
  /** Coins that can still be added */
  room: number;
  busy: string | null; botUses: boolean; onAdd: () => void; onDelete: () => void;
}) {
  const tooSmall = !((INTERVAL_MINUTES[p.interval] ?? 0) >= 1);
  const basket = basketOf(p);
  const count = basket.length || 1;
  const blocker = tooSmall ? "Timeframe เล็กเกินไป — server ตรวจได้นาทีละครั้ง"
    : presetBlocker(p, market) ?? (count > room && !full ? `เฝ้ารวมได้สูงสุด ${MAX_ALL_COINS} เหรียญ เหลือเพิ่มได้อีก ${room}` : null);
  const cpu = cpuPctOf(p.interval) * count;
  const heavy = basket.length ? cpu >= 3 : (INTERVAL_MINUTES[p.interval] ?? 60) < HEAVY_BELOW_MIN;
  const b = p.backtest;
  return (
    <li className="flex items-center gap-2 py-2 pl-3 pr-2 sm:gap-3">
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium">{nameOf(p)}</p>
        <p className="text-[10px] text-muted-foreground">
          <b className="text-foreground">{basket.length ? `${basket.length} เหรียญ` : p.symbol}</b> · {p.interval} · {MODE_TEXT[presetDirection(p)]}{extrasText(p.config).map((x) => ` · ${x}`)}
          {b && <> · ทดสอบได้ <span className={toneClass(b.totalReturnPct)}>{fmtPct(b.totalReturnPct)}</span></>}
        </p>
        {basket.length > 0 && <p className="line-clamp-2 text-[10px] leading-snug text-muted-foreground">{basket.map(coinText).join(" ")}</p>}
        {blocker && !watched && <p className="text-[10px] leading-snug text-warn">{blocker}</p>}
        {heavy && !blocker && !watched && <p className="text-[10px] leading-snug text-muted-foreground">{basket.length ? `${basket.length} เหรียญ แท่ง ${p.interval}` : `Timeframe ${p.interval}`} ใช้ Active CPU ของ Vercel ราว {Math.round(cpu)}% ของโควตาฟรี</p>}
        {botUses && <p className="text-[10px] leading-snug text-muted-foreground">บอทในแท็บบอท เลือกกลยุทธ์นี้อยู่</p>}
      </div>
      {watched ? (
        <span className="flex shrink-0 items-center gap-1 text-[10px] font-medium text-up"><Eye size={12} /> เฝ้าอยู่</span>
      ) : (
        <Button size="sm" variant="outline" className="h-8 shrink-0" onClick={onAdd} disabled={!!busy || !!blocker || full}>
          {busy === `add:${p.id}` ? <CircleNotch size={12} className="animate-spin" /> : <Plus size={12} />} {basket.length ? "เฝ้าทั้งชุด" : "เฝ้า"}
        </Button>
      )}
      <DeletePreset name={`${nameOf(p)} ${basket.length ? `${basket.length} เหรียญ` : p.symbol}`} inUse={botUses} onDelete={onDelete} />
    </li>
  );
}

export function WatchesSection({ view, presets, botPreset, now, busy, initialMarket, highlight, hold, priceOf, onAdd, onAddHold, onDeletePreset, onPause, onRemove, onRemoveCoin }: {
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
  /** Rule for a whole set the page was opened for */
  hold: BtcHold | null;
  /** Latest price of a followed coin (null while unknown) */
  priceOf: (w: UnitView) => number | null;
  onAdd: (p: BotPreset, market: AlertMarket) => void;
  onAddHold: (h: BtcHold) => void;
  /** Removes the preset from this browser only — a watch made from it keeps running */
  onDeletePreset: (id: string) => void;
  onPause: (id: string, paused: boolean) => void;
  onRemove: (id: string) => void;
  /** Take one coin out of a basket */
  onRemoveCoin: (id: string, symbol: string) => void;
}) {
  const [market, setMarket] = useState<AlertMarket>(initialMarket);
  const full = view.watches.length >= MAX_WATCHES;
  const allCoins = view.watches.reduce((n, w) => n + coinsOf(w).length, 0);
  const holdWatched = !!hold && view.watches.some((w) => w.btcHold && sameHold(w.btcHold, hold));
  const list = highlight ? [...presets].sort((a, b) => Number(b.id === highlight) - Number(a.id === highlight)) : presets;

  return (
    <Section step={2} done={view.watches.length > 0} title="กลยุทธ์ที่ให้ server เฝ้า"
      desc="ตรวจทุกครั้งที่แท่งเทียนปิด ด้วยเครื่องคำนวณเดียวกับหน้ากราฟ และบอท — แจ้งเมื่อกลยุทธ์เปลี่ยนสถานะ (เข้า / ปิด / กลับด้าน)">
      <div className="space-y-4">
        {hold && !holdWatched && (
          <div className="space-y-2 border border-primary p-3">
            <p className="text-xs font-semibold">เตือนเมื่อ BTC ข้ามเส้น {hold.length} วัน</p>
            <p className="text-[11px] leading-snug text-muted-foreground">
              ตรวจวันละครั้งหลังแท่งวันปิดตอน 7 โมงเช้า ข้ามขึ้นเตือนให้ซื้อ ข้ามลงเตือนให้ขาย ทั้งชุด {hold.coins.length} เหรียญ ({hold.coins.map(coinText).join(" ")}) คุณกดซื้อขายเอง · เพิ่มแล้วยังไม่เตือนทันที รอข้ามครั้งถัดไป
            </p>
            <Button className="h-11 w-full" onClick={() => onAddHold(hold)} disabled={!!busy || full || allCoins >= MAX_ALL_COINS}>
              {busy === "add:hold" ? <CircleNotch size={14} className="animate-spin" /> : <Plus size={14} />} เฝ้ากฎนี้
            </Button>
          </div>
        )}
        {view.watches.length === 0 ? (
          <Empty icon={<Eye size={22} />} title="ยังไม่ได้เฝ้ากลยุทธ์ใด">เลือกจากรายการด้านล่าง</Empty>
        ) : (
          <ul className="space-y-2">
            {view.watches.map((w) => (w.btcHold ? (
              <HoldCard key={w.id} w={w} now={now} busy={busy} onPause={(v) => onPause(w.id, v)} onRemove={() => onRemove(w.id)} />
            ) : w.coins?.length ? (
              <BasketCard key={w.id} w={w} now={now} busy={busy} priceOf={priceOf} onPause={(v) => onPause(w.id, v)} onRemove={() => onRemove(w.id)} onRemoveCoin={(s) => onRemoveCoin(w.id, s)} />
            ) : (
              <WatchCard key={w.id} w={w} now={now} busy={busy} price={priceOf(w)} onPause={(v) => onPause(w.id, v)} onRemove={() => onRemove(w.id)} />
            )))}
          </ul>
        )}

        <div>
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-semibold">เพิ่มจากกลยุทธ์ที่ทดสอบแล้ว <span className="font-normal text-muted-foreground">({view.watches.length}/{MAX_WATCHES} รายการ · {allCoins}/{MAX_ALL_COINS} เหรียญ)</span></p>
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
                  <PresetRow key={p.id} p={p} market={market} busy={busy} full={full} room={MAX_ALL_COINS - allCoins} botUses={p.id === botPreset}
                    watched={view.watches.some((w) => w.market === market && sameSetup(w, p))}
                    onAdd={() => onAdd(p, market)} onDelete={() => onDeletePreset(p.id)} />
                ))}
              </ul>
              <p className="mt-1.5 text-[10px] leading-relaxed text-muted-foreground">
                {market === "spot" ? "Spot: แจ้งเฉพาะฝั่ง Long — สัญญาณ Short นับเป็น “ปิด / ไม่ถือ”" : "Futures: แจ้งทั้งฝั่ง Long และ Short"}
                {" · "}ชุดหลายเหรียญที่สัญญาณมาพร้อมกันจะรวมเป็นแจ้งเตือนเดียว · เพิ่มแล้วจะ<b>ไม่แจ้งทันที</b>ถ้ากลยุทธ์ถือสถานะอยู่แล้ว — รอการเปลี่ยนครั้งถัดไป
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
