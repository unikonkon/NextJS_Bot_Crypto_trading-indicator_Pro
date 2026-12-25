import { cn } from "@/lib/utils";
import type { MonthResult } from "../lib/months";
import { toneClass } from "../lib/format";
import { shortPct } from "./try-parts";

export const MONTH_LABELS = ["เดือนขึ้น", "ออกข้าง", "เดือนลง"] as const;
/** A month this good (or bad) fills its half of the bar, % */
const FULL = 16;

/** What the style makes in an average rising, flat and falling month: bars from a middle line */
export function MonthBars({ m }: { m: MonthResult }) {
  return (
    <span className="grid grid-cols-3 gap-1.5">
      {m.map((v, k) => {
        const h = Math.max(4, Math.min(100, (Math.abs(v) / FULL) * 100));
        return (
          <span key={k} className="flex min-w-0 items-center gap-1.5 rounded-lg bg-muted/40 px-1.5 py-1">
            <span className="relative h-8 w-2 shrink-0" aria-hidden>
              <span className="absolute inset-x-[-2px] top-1/2 h-px bg-foreground/25" />
              <span className={cn("absolute inset-x-0", v >= 0 ? "bottom-1/2 rounded-t-sm bg-up" : "top-1/2 rounded-b-sm bg-down")} style={{ height: `${h / 2}%` }} />
            </span>
            <span className="min-w-0 text-[11px] leading-tight text-muted-foreground">{MONTH_LABELS[k]}<b className={cn("block text-xs tabular-nums", toneClass(v))}>{shortPct(v)}</b></span>
          </span>
        );
      })}
    </span>
  );
}
