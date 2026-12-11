"use client";

import { CaretDown, Database, CircleNotch } from "@phosphor-icons/react";
import { ThemeToggle } from "@/components/theme-toggle";
import { headerAction } from "@/components/page-header";
import { cn } from "@/lib/utils";
import { INTERVALS, type Interval } from "@/lib/types/kline";
import { fmtPct, fmtPrice, toneClass } from "../lib/format";

const QUICK_INTERVALS: Interval[] = ["5m", "15m", "30m", "1h", "2h", "4h", "1d"];

/** 40000 → "40K", 2192 → "2.2K", 500 → "500" */
function compactBars(n: number): string {
  if (n < 1000) return String(n);
  const k = n / 1000;
  return `${k >= 100 || Number.isInteger(k) ? Math.round(k) : k.toFixed(1)}K`;
}

/** Timeframe picker: the common ones as one segmented row, the rest in a select */
export function IntervalBar({ interval, onInterval, className }: { interval: Interval; onInterval: (i: Interval) => void; className?: string }) {
  const other = !QUICK_INTERVALS.includes(interval);
  return (
    <div role="group" aria-label="ช่วงเวลาของแท่งเทียน" className={cn("flex gap-0.5 rounded-xl bg-muted p-1", className)}>
      {QUICK_INTERVALS.map((i) => (
        <button
          key={i}
          type="button"
          aria-pressed={interval === i}
          onClick={() => onInterval(i)}
          className={cn(
            "h-10 min-w-0 flex-1 rounded-lg text-[13px] tabular-nums transition-colors lg:h-9 lg:w-12 lg:flex-none",
            interval === i ? "bg-primary font-semibold text-primary-foreground shadow-sm" : "font-medium text-muted-foreground hover:text-foreground",
          )}
        >
          {i}
        </button>
      ))}
      <select
        value={other ? interval : ""}
        onChange={(e) => e.target.value && onInterval(e.target.value as Interval)}
        className={cn(
          "h-10 min-w-0 flex-1 rounded-lg px-0.5 text-center text-[13px] outline-none lg:h-9 lg:w-16 lg:flex-none",
          other ? "bg-primary font-semibold text-primary-foreground" : "bg-transparent font-medium text-muted-foreground",
        )}
        aria-label="ช่วงเวลาอื่น"
      >
        <option value="">อื่นๆ</option>
        {INTERVALS.filter((i) => !QUICK_INTERVALS.includes(i)).map((i) => <option key={i} value={i}>{i}</option>)}
      </select>
    </div>
  );
}

interface Props {
  symbol: string;
  interval: Interval;
  onInterval: (i: Interval) => void;
  lastClose: number | null;
  changePct: number | null;
  barCount: number;
  loading: boolean;
  onOpenData: () => void;
  onOpenSymbol: () => void;
}

/**
 * Header of the chart page: the pair and its price, the data button, and (from `lg` up) the timeframes.
 * On phones the timeframes are the first row of the page instead, so the bar stays one row tall.
 */
export function TopBar({ symbol, interval, onInterval, lastClose, changePct, barCount, loading, onOpenData, onOpenSymbol }: Props) {
  return (
    <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 lg:static lg:border-b-0 lg:backdrop-blur-none">
      <div className="mx-auto flex min-h-16 max-w-[1600px] items-center gap-3 px-4 py-2 lg:min-h-0 lg:pb-0 lg:pt-4">
        <button type="button" onClick={onOpenSymbol} className="-ml-1.5 flex min-w-0 flex-col items-start px-1.5 py-1 text-left hover:bg-muted max-lg:flex-1 max-lg:basis-0" aria-label="เลือกคู่เหรียญ">
          <span className="flex max-w-full items-center gap-1.5 text-xl font-bold leading-tight tracking-tight">
            <span className="truncate">{symbol}</span><CaretDown size={14} weight="bold" className="shrink-0 text-muted-foreground" />
          </span>
          <span className="max-w-full truncate text-xs tabular-nums leading-tight text-muted-foreground">
            {lastClose !== null ? fmtPrice(lastClose) : "—"}{" "}
            {changePct !== null && <span className={cn("font-semibold", toneClass(changePct))}>{fmtPct(changePct)}</span>}
          </span>
        </button>

        <IntervalBar interval={interval} onInterval={onInterval} className="hidden lg:flex" />

        <div className="ml-auto flex shrink-0 items-center gap-2">
          <button type="button" onClick={onOpenData} className={cn(headerAction, "text-foreground")} aria-label="ข้อมูลแท่งเทียน" title="ข้อมูลแท่งเทียน · จำนวนแท่ง ช่วงเวลา ไฟล์ CSV">
            {loading ? <CircleNotch size={16} className="animate-spin" /> : <Database size={16} />}
            {barCount > 0 ? (
              <>
                <span className="tabular-nums sm:hidden">{compactBars(barCount)} แท่ง</span>
                <span className="hidden tabular-nums sm:inline">{barCount.toLocaleString()} แท่ง</span>
              </>
            ) : (
              <span>ข้อมูล</span>
            )}
          </button>
          <ThemeToggle className="lg:hidden" />
        </div>
      </div>
    </header>
  );
}
