"use client";

import { CaretRight, CircleNotch, Clock, Funnel, TrendDown, TrendUp, Warning } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import type { BacktestResult } from "@/lib/engine/types";
import { fmtDate, fmtPct, fmtPrice, toneClass } from "../lib/format";
import type { HtfStatus } from "./strategy-panel";

/** Two decimals read fine up to ±99.99% — beyond that one is enough and keeps the cell narrow */
const pct = (v: number) => fmtPct(v, Math.abs(v) >= 100 ? 1 : 2);

/** The strategy's big-trend filter and the side it allows at the last bar — second row of the banner */
function FilterRow({ filter }: { filter: HtfStatus }) {
  const state = !filter.applies ? <span className="text-warn">ไม่มีผลกับกราฟ {filter.chartTf} · ใช้ได้เมื่อ timeframe ต่ำกว่าตัวกรอง</span>
    : filter.error ? <span className="text-down">โหลดข้อมูลตัวกรองไม่สำเร็จ</span>
    : filter.loading || filter.state === null ? <span className="animate-pulse text-muted-foreground">กำลังโหลด…</span>
    : filter.state === 1 ? <b className="inline-flex items-center gap-1 text-up"><TrendUp size={13} weight="bold" /> ขาขึ้น · เปิดได้เฉพาะ Long</b>
    : filter.state === -1 ? <b className="inline-flex items-center gap-1 text-down"><TrendDown size={13} weight="bold" /> ขาลง · เปิดได้เฉพาะ Short</b>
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

/**
 * What the strategy holds at the last bar — the first thing to read on the chart page.
 * `live`: the data runs up to now, so this is the current signal; otherwise it is the state at the end of the data.
 * `filter`: the higher-timeframe trend filter of the strategy, when one is set — shown as a second row.
 */
export function SignalBanner({ result, busy, error, live, name, filter, className }: {
  result: BacktestResult | null;
  /** "กำลังโหลดข้อมูล…" / "กำลังทดสอบ…" while working */
  busy: string | null;
  error: string | null;
  live: boolean;
  name: string;
  filter?: HtfStatus | null;
  className?: string;
}) {
  const side = result?.openSide ?? null;
  const last = result?.trades.length ? result.trades[result.trades.length - 1] : null;
  // The last trade is the open one while the strategy still holds it
  const open = side && last?.exitReason === "end" ? last : null;
  const tone = side === "long" ? "up" : side === "short" ? "down" : "flat";

  const title = error && !result ? "ยังทดสอบไม่ได้"
    : !result ? (busy ?? "ยังไม่มีผลทดสอบ")
    : side ? `ถือ ${side === "long" ? "LONG" : "SHORT"}` : "ว่าง · รอสัญญาณ";
  const detail = error && !result ? error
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
        <p className={cn("text-lg font-bold leading-tight", tone === "up" ? "text-up" : tone === "down" ? "text-down" : "")}>{title}</p>
        {detail && <p className={cn("text-xs tabular-nums", error && !result ? "text-warn" : "text-muted-foreground")}>{detail}</p>}
      </div>
      {open && <span className={cn("shrink-0 text-lg font-bold tabular-nums", toneClass(open.pnlPct))}>{fmtPct(open.pnlPct, 1)}</span>}
    </div>
    {filter?.enabled && <FilterRow filter={filter} />}
    </div>
  );
}

/** The backtest in four numbers (five from `sm` up) — tap for the full results */
export function StatsStrip({ result, dim, onClick, className }: {
  result: BacktestResult | null;
  /** A new run is in progress — the numbers are from the last one */
  dim?: boolean;
  onClick: () => void;
  className?: string;
}) {
  const r = result;
  const cells: { label: string; value: string; tone?: string; wide?: boolean }[] = [
    { label: "กำไรรวม", value: r ? pct(r.totalReturnPct) : "—", tone: r ? toneClass(r.totalReturnPct) : undefined },
    { label: "เทรด", value: r ? r.totalTrades.toLocaleString() : "—" },
    { label: "ชนะ", value: r ? `${r.winRate.toFixed(0)}%` : "—" },
    { label: "ขาดทุนสูงสุด", value: r ? `−${r.maxDrawdownPct.toFixed(1)}%` : "—", tone: r ? "text-down" : undefined },
    { label: "ซื้อแล้วถือ", value: r ? pct(r.buyAndHoldPct) : "—", wide: true },
  ];
  return (
    <button type="button" onClick={onClick} disabled={!r} aria-label="ดูผลทดสอบแบบละเอียด"
      className={cn("flex w-full items-center gap-2 rounded-xl border bg-card px-4 py-3 text-left transition-colors enabled:hover:bg-muted/40", className)}>
      <span className={cn("grid min-w-0 flex-1 grid-cols-4 gap-2 sm:grid-cols-5", dim && "opacity-50")}>
        {cells.map((c) => (
          <span key={c.label} className={cn("min-w-0", c.wide && "hidden sm:block")}>
            <span className="block truncate text-[11px] text-muted-foreground">{c.label}</span>
            <span className={cn("block truncate text-base font-bold tabular-nums", r ? c.tone : "text-muted-foreground")}>{c.value}</span>
          </span>
        ))}
      </span>
      <CaretRight size={14} className="shrink-0 text-muted-foreground" />
    </button>
  );
}
