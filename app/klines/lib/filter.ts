import { normalizeHtf } from "@/lib/engine/htf";
import { HTF_MINUTES, type HtfFilter, type HtfInterval } from "@/lib/engine/types";

/** The big-trend filter as it can be used on a chart of `tfMinutes`: its own timeframe, else weekly (null = the chart is weekly or longer) */
export function trendFilter(f: Partial<HtfFilter> | undefined, tfMinutes: number): HtfFilter | null {
  const h = normalizeHtf(f);
  if (HTF_MINUTES[h.interval] > tfMinutes) return h;
  return HTF_MINUTES["1w"] > tfMinutes ? { ...h, interval: "1w" } : null;
}

/**
 * The filter after the chart moves to another timeframe. A daily filter does nothing on a daily chart, so it is
 * raised to weekly there; `back` remembers where it came from and is restored on a shorter chart.
 */
export function filterForTimeframe(f: HtfFilter, back: HtfInterval | null, tfMinutes: number): { htf: HtfFilter; back: HtfInterval | null } {
  const from = f.interval === "1w" ? back : null; // changed by hand since: nothing to restore
  if (!f.enabled) return { htf: f, back: from };
  if (from && HTF_MINUTES[from] > tfMinutes) return { htf: { ...f, interval: from }, back: null };
  const fits = trendFilter(f, tfMinutes);
  if (!fits || fits.interval === f.interval) return { htf: f, back: from };
  return { htf: { ...f, interval: fits.interval }, back: from ?? f.interval };
}
