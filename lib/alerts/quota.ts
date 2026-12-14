/**
 * How much of the free plans the alert scheduler uses, estimated from the watched timeframes.
 * Pure (no storage, no network) — used by the /alerts page.
 *
 * Limits and unit costs as read on 14 Dec 2026 (Vercel Usage + Observability, Upstash console) while a 12h and
 * a 3m strategy were watched: 733 calls and 37 s of Active CPU in 12 hours, ~4,800 Redis commands a day.
 * The real numbers are on those pages; this only tells what a set of timeframes will cost before it is added.
 */
import { INTERVAL_MINUTES } from "@/lib/types/kline";

const DAY_MIN = 1440;
/** Vercel Hobby counts the last 30 days (a moving window, no reset day); Upstash counts a month */
const WINDOW_DAYS = 30;

export const FREE_LIMITS = {
  /** Vercel Hobby · Fluid Active CPU */
  cpuMs: 4 * 3_600_000,
  /** Vercel Hobby · Function Invocations */
  invocations: 1_000_000,
  /** Upstash Redis free · commands */
  commands: 500_000,
} as const;

/** A call that finds no closed candle: reads watches + state, stores the tick time */
const IDLE_CPU_MS = 12;
const IDLE_COMMANDS = 2;
/** One strategy evaluated on a closed candle (candles fetched, indicator and big-trend filter computed) */
const EVAL_CPU_MS = 130;
/** A call with work to do, however many strategies are due: + lock, state read again, state stored, unlock */
const DUE_COMMANDS = 6;

const minutesOf = (interval: string) => (INTERVAL_MINUTES as Record<string, number>)[interval] ?? 0;
const share = (perDay: number, limit: number) => ((perDay * WINDOW_DAYS) / limit) * 100;

export interface QuotaEstimate {
  /** % of the free limit, per 30 days */
  cpuPct: number;
  invocationsPct: number;
  commandsPct: number;
}

/** @param intervals timeframe of every strategy that is watched and not paused */
export function estimateQuota(intervals: string[]): QuotaEstimate {
  const mins = intervals.map(minutesOf).filter((m) => m >= 1);
  // Candles close on multiples of their length, so strategies on the same minute share one call
  let due = 0;
  for (let t = 0; t < DAY_MIN; t++) if (mins.some((m) => t % m === 0)) due++;
  const evals = mins.reduce((sum, m) => sum + DAY_MIN / m, 0);
  const idle = DAY_MIN - due;
  return {
    cpuPct: share(idle * IDLE_CPU_MS + evals * EVAL_CPU_MS, FREE_LIMITS.cpuMs),
    invocationsPct: share(DAY_MIN, FREE_LIMITS.invocations),
    commandsPct: share(idle * IDLE_COMMANDS + due * DUE_COMMANDS, FREE_LIMITS.commands),
  };
}

/** Active CPU one more strategy on this timeframe adds, in % of the free limit */
export function cpuPctOf(interval: string): number {
  const m = minutesOf(interval);
  return m >= 1 ? share((DAY_MIN / m) * EVAL_CPU_MS, FREE_LIMITS.cpuMs) : 0;
}
