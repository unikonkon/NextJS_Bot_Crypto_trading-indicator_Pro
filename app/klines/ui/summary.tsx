"use client";

import { CaretRight, CircleNotch, Clock, CurrencyBtc, Funnel, HourglassMedium, TrendDown, TrendUp, Warning } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { isRuined } from "@/lib/engine/backtest";
import type { Ahead } from "@/lib/engine/ahead";
import type { BacktestResult, Bars, TradeMode } from "@/lib/engine/types";
import { fmtDate, fmtDay, fmtPct, fmtPrice, fmtSpan, toneClass } from "../lib/format";
import { AheadRows } from "./ahead-rows";
import type { HtfStatus } from "./strategy-panel";

/** Two decimals read fine up to ±99.99% — beyond that one is enough and keeps the cell narrow */
const pct = (v: number) => fmtPct(v, Math.abs(v) >= 100 ? 1 : 2);

/** What a filter pointing up / down means for a strategy trading `mode` */
export function allowed(state: 1 | -1, mode: TradeMode | undefined): string {
  if (state === -1 && mode === "long") return "ยังไม่ซื้อ";
  if (state === 1 && mode === "short") return "ยังไม่ชอร์ต";
  return state === 1 ? "เปิดได้เฉพาะ Long" : "เปิดได้เฉพาะ Short";
}

/** The strategy's big-trend filter and the side it allows at the last bar (`brief`: the rows above say what it allows) */
function FilterRow({ filter, trades, brief }: { filter: HtfStatus; trades?: TradeMode; brief: boolean }) {
  const allows = (s: 1 | -1) => (brief ? "" : ` · ${allowed(s, trades)}`);
  const state = !filter.applies ? <span className="text-warn">ไม่มีผลกับกราฟ {filter.chartTf} · ใช้ได้เมื่อ timeframe ต่ำกว่าตัวกรอง</span>
    : filter.error ? <span className="text-down">โหลดข้อมูลตัวกรองไม่สำเร็จ</span>
    : filter.loading || filter.state === null ? <span className="animate-pulse text-muted-foreground">กำลังโหลด…</span>
    : filter.state === 1 ? <b className="inline-flex items-center gap-1 text-up"><TrendUp size={13} weight="bold" /> ขาขึ้น{allows(1)}</b>
    : filter.state === -1 ? <b className="inline-flex items-center gap-1 text-down"><TrendDown size={13} weight="bold" /> ขาลง{allows(-1)}</b>
    : <b className="text-muted-foreground">ยังไม่ทราบทิศ · ไม่เปิดไม้</b>;
  const known = filter.applies && !filter.error && !filter.loading && !!filter.state;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-t border-inherit px-4 py-2 text-[10px]">
      <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <Funnel size={13} className="shrink-0" />
        <span className="truncate"><span className="font-medium text-foreground">{filter.label}</span></span>
      </span>
      <span className="ml-auto flex items-center gap-1.5">
        {state}
        {known && filter.since !== null && <span className="hidden text-[10px] tabular-nums text-muted-foreground sm:inline">ตั้งแต่ {fmtDate(filter.since, true)}</span>}
      </span>
    </div>
  );
}

export interface BtcStatus {
  loading: boolean;
  error: string | null;
  /** At the last bar: +1 BTC above its 200-day average, −1 below, 0 unknown, null not computed */
  state: number | null;
}

/** The "look at BTC too" filter: one row under the big-trend filter */
function BtcRow({ btc, trades, brief }: { btc: BtcStatus; trades?: TradeMode; brief: boolean }) {
  const allows = (s: 1 | -1) => (brief ? "" : ` · ${allowed(s, trades)}`);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-t border-inherit px-4 py-2 text-[10px]">
      <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground"><CurrencyBtc size={13} className="shrink-0" /><span className="font-medium text-foreground">ดู BTC ด้วย</span></span>
      <span className="ml-auto">
        {btc.error ? <span className="text-down">โหลดข้อมูล BTC ไม่สำเร็จ</span>
          : btc.loading || btc.state === null ? <span className="animate-pulse text-muted-foreground">กำลังโหลด…</span>
          : btc.state === 1 ? <b className="text-up">BTC เหนือค่าเฉลี่ย 200 วัน{allows(1)}</b>
          : btc.state === -1 ? <b className="text-down">BTC ใต้ค่าเฉลี่ย 200 วัน{allows(-1)}</b>
          : <b className="text-muted-foreground">ยังไม่ทราบทิศ · ไม่เปิดไม้</b>}
      </span>
    </div>
  );
}

/**
 * The last candle has not closed. "signal": what the banner says was decided on that candle, so it may still
 * disappear; "bar": it rests on closed candles, only the numbers move.
 */
function unsettled(r: BacktestResult | null, forming: boolean): "signal" | "bar" | null {
  if (!r || !forming) return null;
  const last = r.equityCurve.length - 1;
  const t = r.trades[r.trades.length - 1];
  const fresh = r.fill === "close" && !!t && (r.openSide ? t.entryIdx === last : t.exitIdx === last && t.exitReason === "signal");
  return fresh ? "signal" : "bar";
}

/**
 * What the strategy holds at the last bar — the first thing to read on the chart page.
 * `live`: the data runs up to now, so this is the current signal; otherwise it is the state at the end of the data.
 * `filter`: the higher-timeframe trend filter of the strategy, when one is set — shown as a second row.
 */
export function SignalBanner({ result, busy, error, live, name, filter, btc, formingUntil = null, trades, ahead, className }: {
  result: BacktestResult | null;
  /** "กำลังโหลดข้อมูล…" / "กำลังทดสอบ…" while working */
  busy: string | null;
  error: string | null;
  live: boolean;
  name: string;
  filter?: HtfStatus | null;
  /** The BTC filter, when it is on */
  btc?: BtcStatus | null;
  /** The last candle was still open when it was loaded: when it closes (null = closed, or not known) */
  formingUntil?: number | null;
  /** Sides the strategy trades — a filter that allows only the other side means "wait", not "Short" */
  trades?: TradeMode;
  /** The next move of the strategy (undefined = being worked out, null = cannot be). Leave out = not shown */
  ahead?: { value: Ahead | null | undefined } | null;
  className?: string;
}) {
  const side = result?.openSide ?? null;
  const last = result?.trades.length ? result.trades[result.trades.length - 1] : null;
  // The last trade is the open one while the strategy still holds it
  const open = side && last?.exitReason === "end" ? last : null;
  const ruined = !!result && isRuined(result);
  const settling = unsettled(result, live && formingUntil !== null && !ruined);
  const next = live && result && !ruined && ahead ? ahead : null;
  const against = (d: 1 | -1) => (btc?.state === -d ? "btc" as const : filter?.enabled && filter.applies && filter.state === -d ? "trend" as const : null);
  const tone = side === "long" ? "up" : side === "short" ? "down" : "flat";

  const title = error && !result ? "ยังทดสอบไม่ได้"
    : !result ? (busy ?? "ยังไม่มีผลทดสอบ")
    : ruined ? "เงินหมดแล้ว"
    : side ? `ถือ ${side === "long" ? "LONG" : "SHORT"}` : "ว่าง · รอสัญญาณ";
  const detail = error && !result ? error
    : ruined ? `${result?.ruinedAt ? `ตั้งแต่ ${fmtDay(result.ruinedAt)} ` : ""}ในการทดสอบนี้ การทดสอบหยุดแค่นั้น`
    : open ? `ตั้งแต่ ${fmtDate(open.entryTime)} ที่ ${fmtPrice(open.entryPrice)}`
    : result && last ? `เทรดล่าสุดปิด ${fmtDate(last.exitTime)} · ${fmtPct(last.pnlPct, 1)}`
    : result ? "ยังไม่มีเทรดในช่วงข้อมูลนี้" : null;

  return (
    <div className={cn(
      "rounded-xl border",
      tone === "up" ? "border-up/40 bg-up/10" : tone === "down" ? "border-down/40 bg-down/10" : "bg-card",
      className,
    )}>
    <div className="flex items-center gap-3 px-4 py-3">
      <span className={cn(
        "grid size-11 shrink-0 place-items-center rounded-lg",
        tone === "up" ? "bg-up text-up-foreground" : tone === "down" ? "bg-down text-down-foreground" : "bg-muted text-muted-foreground",
      )}>
        {busy && !result ? <CircleNotch size={22} className="animate-spin" />
          : tone === "up" ? <TrendUp size={22} weight="bold" />
          : tone === "down" ? <TrendDown size={22} weight="bold" />
          : error ? <Warning size={22} /> : <Clock size={22} />}
      </span>
      <div className={cn("min-w-0 flex-1", busy && result && "opacity-60")}>
        <p className="truncate text-xs text-muted-foreground">{busy && result ? busy : live ? "สัญญาณตอนนี้" : "สถานะท้ายข้อมูล"} · {name}</p>
        <p className={cn("text-lg font-bold leading-tight", tone === "up" ? "text-up" : tone === "down" || ruined ? "text-down" : "")}>
          {title}
          {settling === "signal" && (
            <span className="ml-2 inline-flex items-center gap-1 rounded-md border border-warn/50 px-1.5 py-0.5 align-middle text-[11px] font-semibold text-warn"><HourglassMedium size={12} weight="fill" /> ยังไม่นิ่ง</span>
          )}
        </p>
        {detail && <p className={cn("text-xs tabular-nums", error && !result ? "text-warn" : "text-muted-foreground")}>{detail}</p>}
        {settling === "signal" && !next?.value ? (
          <p className="mt-0.5 text-xs leading-snug text-warn">สัญญาณนี้เพิ่งเกิดบนแท่งที่ยังไม่ปิด อาจหายไปได้จนกว่าแท่งจะปิด {fmtDate(formingUntil!)}</p>
        ) : settling === "bar" && !next ? (
          <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">แท่งล่าสุดยังไม่ปิด ผลขยับได้จนถึง {fmtDate(formingUntil!)}</p>
        ) : null}
      </div>
      {open && <span className={cn("shrink-0 text-lg font-bold tabular-nums", toneClass(open.pnlPct))}>{fmtPct(open.pnlPct, 1)}</span>}
    </div>
    {next && <AheadRows ahead={next.value} trades={trades} blocked={{ up: against(1), down: against(-1) }} closing={formingUntil}
      only={settling === "signal" && next.value ? (side === "long" || (!side && next.value.held === "short") ? "up" : "down") : null} />}
    {filter?.enabled && <FilterRow filter={filter} trades={trades} brief={!!next?.value} />}
    {btc && <BtcRow btc={btc} trades={trades} brief={!!next?.value} />}
    </div>
  );
}

/** The stretch of candles the numbers come from, warm-up left out. The candle in progress counts up to when it was loaded */
function Period({ bars, startIndex, asOf }: { bars: Bars; startIndex: number; asOf: number | null }) {
  const from = bars.time[startIndex];
  const last = bars.klines[bars.length - 1];
  if (from === undefined || !last) return null;
  const to = Math.max(last.openTime, Math.min(last.closeTime, asOf ?? Infinity));
  // A few days of small candles: the day alone would say little
  const at = to - from < 3 * 86_400_000 ? fmtDate : fmtDay;
  return (
    <span className="mb-2 flex flex-wrap items-baseline gap-x-2 text-xs">
      <span>ทดสอบย้อนหลัง <b>{fmtSpan(to - from)}</b></span>
      <span className="text-[11px] tabular-nums text-muted-foreground">{at(from)} → {at(to)}</span>
    </span>
  );
}

/** How long a period was tested, then the backtest in four numbers (five from `sm` up) — tap for the full results */
export function StatsStrip({ result, bars, asOf, dim, onClick, className }: {
  result: BacktestResult | null;
  /** The candles `result` was computed on */
  bars: Bars;
  /** When they were loaded (ms) */
  asOf: number | null;
  /** A new run is in progress — the numbers are from the last one */
  dim?: boolean;
  onClick: () => void;
  className?: string;
}) {
  const r = result;
  const cells: { label: string; value: string; tone?: string; wide?: boolean }[] = [
    r && isRuined(r) ? { label: r.ruinedAt ? `หมดเมื่อ ${fmtDay(r.ruinedAt)}` : "กำไรรวม", value: "เงินหมด", tone: "text-down" }
      : { label: "กำไรรวม", value: r ? pct(r.totalReturnPct) : "—", tone: r ? toneClass(r.totalReturnPct) : undefined },
    { label: "เทรด", value: r ? r.totalTrades.toLocaleString() : "—" },
    { label: "ชนะ", value: r ? `${r.winRate.toFixed(0)}%` : "—" },
    { label: "ขาดทุนสูงสุด", value: r ? `−${r.maxDrawdownPct.toFixed(1)}%` : "—", tone: r ? "text-down" : undefined },
    { label: "ซื้อแล้วถือ", value: r ? pct(r.buyAndHoldPct) : "—", wide: true },
  ];
  return (
    <button type="button" onClick={onClick} disabled={!r} aria-label="ดูผลทดสอบแบบละเอียด"
      className={cn("flex w-full items-center gap-2 rounded-xl border bg-card px-4 py-3 text-left transition-colors enabled:hover:bg-muted/40", className)}>
      <span className={cn("min-w-0 flex-1", dim && "opacity-50")}>
        {r && <Period bars={bars} startIndex={r.startIndex} asOf={asOf} />}
        <span className="grid grid-cols-4 gap-2 sm:grid-cols-5">
          {cells.map((c) => (
            <span key={c.label} className={cn("min-w-0", c.wide && "hidden sm:block")}>
              <span className="block truncate text-[11px] text-muted-foreground">{c.label}</span>
              <span className={cn("block truncate text-base font-bold tabular-nums", r ? c.tone : "text-muted-foreground")}>{c.value}</span>
            </span>
          ))}
        </span>
      </span>
      <CaretRight size={14} className="shrink-0 text-muted-foreground" />
    </button>
  );
}
