"use client";

import { CaretRight, CircleNotch, Clock, TrendDown, TrendUp, Warning } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import type { BacktestResult } from "@/lib/engine/types";
import { fmtDate, fmtPct, fmtPrice, toneClass } from "../lib/format";

/** Two decimals read fine up to ±99.99% — beyond that one is enough and keeps the cell narrow */
const pct = (v: number) => fmtPct(v, Math.abs(v) >= 100 ? 1 : 2);

/**
 * What the strategy holds at the last bar — the first thing to read on the chart page.
 * `live`: the data runs up to now, so this is the current signal; otherwise it is the state at the end of the data.
 */
export function SignalBanner({ result, busy, error, live, name, className }: {
  result: BacktestResult | null;
  /** "กำลังโหลดข้อมูล…" / "กำลังทดสอบ…" while working */
  busy: string | null;
  error: string | null;
  live: boolean;
  name: string;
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
      "flex items-center gap-3 rounded-xl border px-4 py-3",
      tone === "up" ? "border-up/40 bg-up/10" : tone === "down" ? "border-down/40 bg-down/10" : "bg-card",
      className,
    )}>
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
