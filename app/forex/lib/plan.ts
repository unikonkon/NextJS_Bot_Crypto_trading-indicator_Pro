/**
 * What the Forex chart needs from the candles kept on this device, and what a fetch would cost. Pure.
 *
 * The page never contacts the data provider by itself: it shows what the device has, and a fetch (one
 * credit of the data key per request) only happens when a button is pressed. These functions say what is
 * lacking so the button can show its cost first.
 */
import { HTF_MINUTES, type HtfInterval } from "@/lib/engine/types";
import { FX_BASE, FX_PAGE, FX_TF_MINUTES, type FxBaseTf, type FxTf } from "@/lib/forex/bars";
import { isFxOpen, nextFxOpen } from "@/lib/forex/calendar";

/** What the chart shows: the latest N candles, or a period (`end` null = up to now) */
export type FxSource = { kind: "latest"; count: number } | { kind: "range"; start: number; end: number | null };

/** Most provider candles loaded for one chart — every 3,400 or so cost a credit */
export const FX_MAX_BASE = 40_000;

/** Candles of a provider timeframe the chart needs */
export interface FxNeed {
  tf: FxBaseTf;
  /** This many market-hours candles, counted back from the newest … */
  count?: number;
  /** … or every candle back to this time (ms) */
  from?: number;
  /** Candles after this time are not needed (null = up to now) */
  to: number | null;
}

/** The candles of one pair and timeframe kept on this device */
export interface FxBlock {
  rows: number;
  first: number | null;
  last: number | null;
  /** When its newest candles were fetched (ms) */
  savedAt: number;
  /** The provider has nothing older than the first candle */
  full: boolean;
}

const tfMsOf = (tf: FxBaseTf) => FX_TF_MINUTES[tf] * 60_000;
/** 1h candles in one candle of a filter timeframe */
const HOURS: Partial<Record<HtfInterval, number>> = { "2h": 2, "4h": 4, "1d": 24, "1w": 120 };
export const fxFilterHours = (interval: HtfInterval | null) => (interval ? HOURS[interval] ?? 0 : 0);

/**
 * Candles to have for a chart of `tf`: its own, and the 1h candles the big-trend filter is built from
 * (`filter` null when both come from the same 1h candles, or no filter is on).
 */
export function fxNeeds(tf: FxTf, source: FxSource, filter: { interval: HtfInterval; warmBars: number } | null): { main: FxNeed; filter: FxNeed | null } {
  const base = FX_BASE[tf];
  const hoursPer = fxFilterHours(filter?.interval ?? null);
  const warm = filter?.warmBars ?? 0;
  if (source.kind === "latest") {
    // One extra candle of room: the first built candle is dropped when the rows start inside it
    const wantMain = Math.min(FX_MAX_BASE, (source.count + (base.factor > 1 ? 1 : 0)) * base.factor);
    const wantFilter = hoursPer ? Math.min(FX_MAX_BASE, warm * hoursPer + Math.ceil((source.count * FX_TF_MINUTES[tf]) / 60) + 2 * hoursPer + 24) : 0;
    if (base.tf === "1h") return { main: { tf: "1h", count: Math.max(wantMain, wantFilter), to: null }, filter: null };
    return { main: { tf: base.tf, count: wantMain, to: null }, filter: hoursPer ? { tf: "1h", count: wantFilter, to: null } : null };
  }
  // A start inside the weekend means the first candle after it
  const from = nextFxOpen(source.start);
  // The filter's warm-up before the period: its candles are 5 trading days in 7 (a weekly one is a whole week)
  const spread = filter?.interval === "1w" ? 1 : 1.45;
  const filterFrom = hoursPer && filter ? nextFxOpen(from - Math.ceil((warm + 2) * HTF_MINUTES[filter.interval] * 60_000 * spread) - 3 * 86_400_000) : from;
  if (base.tf === "1h") return { main: { tf: "1h", from: Math.min(from, filterFrom), to: source.end }, filter: null };
  return { main: { tf: base.tf, from, to: source.end }, filter: hoursPer ? { tf: "1h", from: filterFrom, to: source.end } : null };
}

/** Newer candles than `last` (open time of the newest one kept) exist by now — the weekend adds none */
export function fxStale(last: number, tf: FxBaseTf, now: number): boolean {
  const step = 2 * tfMsOf(tf);
  return now - last > step && (isFxOpen(now) || isFxOpen(last + step));
}

/** Too far behind to continue from: the kept candles are dropped and loaded again */
export const fxTooOld = (last: number, tf: FxBaseTf, now: number) => Math.ceil((now - last) / tfMsOf(tf)) + 3 > FX_PAGE;

/**
 * Candles to ask the provider for before the first one kept (0 = enough). The provider counts the weekend
 * candles it sends too, so this is in its candles, not in market-hours ones.
 */
export function fxOlderRaw(need: FxNeed, first: number | null, rows: number, full: boolean, now: number): number {
  if (full) return 0;
  if (need.from !== undefined) {
    const until = first ?? now;
    return until <= need.from ? 0 : Math.ceil((until - need.from) / tfMsOf(need.tf)) + 3;
  }
  const lack = (need.count ?? 0) - rows;
  return lack <= 0 ? 0 : Math.ceil(lack * 1.4) + Math.ceil(2880 / FX_TF_MINUTES[need.tf]) + 12;
}

export interface FxLack {
  /** Older candles are missing */
  older: boolean;
  /** Newer candles exist than the device has, and the chart runs up to them */
  newer: boolean;
  /** Requests (credits) a fetch of both would make — an estimate */
  credits: number;
}

/** What the device lacks for a need */
export function fxLack(need: FxNeed, block: FxBlock | null, now: number): FxLack {
  const has = block && block.rows > 0 && block.last !== null ? block : null;
  const newer = !!has && fxStale(has.last!, need.tf, now) && (need.to === null || need.to > has.last!);
  // Too far behind: everything is loaded again, the newest candles with it
  const restart = newer && fxTooOld(has!.last!, need.tf, now);
  const raw = has && !restart ? fxOlderRaw(need, has.first, has.rows, has.full, now) : fxOlderRaw(need, null, 0, false, now);
  return { older: raw > 0, newer, credits: Math.ceil(raw / FX_PAGE) + (newer && !restart ? 1 : 0) };
}

/** Calendar time one candle of `tf` takes on average: 5 trading days in 7 (a weekly candle is a whole week) */
export const fxCalendarMs = (tf: FxTf) => FX_TF_MINUTES[tf] * 60_000 * (tf === "1w" ? 1 : 7 / 5);
/** Market-hours candles of `tf` between two times */
export const fxBarsBetween = (from: number, to: number, tf: FxTf) => Math.max(0, Math.round((to - from) / fxCalendarMs(tf)));

export const sourceKey = (s: FxSource) => (s.kind === "latest" ? `n${s.count}` : `r${s.start}-${s.end ?? "now"}`);
