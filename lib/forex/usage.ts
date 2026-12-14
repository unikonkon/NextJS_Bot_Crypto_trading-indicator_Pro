/**
 * How many credits of the forex data key were spent today — counted here, because asking the provider costs
 * a credit itself and its answers carry no daily figure. Server only.
 *
 * Every request of lib/forex/twelve.ts is added up (candles for the page, the alert rounds, the usage check).
 * The count is this server's own: the same key used from somewhere else (another deployment, a dev machine)
 * is only seen after "sync", which replaces the count with the provider's figure. The day turns at 00:00 UTC.
 */
import { kvGet, kvSet } from "@/lib/alerts/store";
import { takeFxSpent, type FxUsage } from "./twelve";

export const FX_USAGE_KEY = "fx:usage";
/** Daily credits of the provider's free plan (replaced by the plan's own figure after a sync) */
export const FX_DAY_CREDITS = 800;

export interface FxDayUsage {
  /** "2026-12-14" (UTC) */
  day: string;
  used: number;
  limit: number;
  /** When the count was last replaced by the provider's own figure today (ms) — null: counted by this server only */
  syncedAt: number | null;
  /** When the provider starts a new day (ms) */
  resetAt: number;
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** What is stored → today's usage (a count of an earlier day is over) */
export function asFxUsage(raw: unknown, now = Date.now()): FxDayUsage {
  const v = (raw && typeof raw === "object" ? raw : {}) as Partial<FxDayUsage>;
  const day = dayOf(now);
  const today = v.day === day;
  return {
    day,
    used: today && Number.isFinite(v.used) ? Math.max(0, Number(v.used)) : 0,
    limit: Number(v.limit) > 0 ? Number(v.limit) : FX_DAY_CREDITS,
    syncedAt: today && typeof v.syncedAt === "number" ? v.syncedAt : null,
    resetAt: Date.parse(`${day}T00:00:00Z`) + 86_400_000,
  };
}

const stored = ({ day, used, limit, syncedAt }: FxDayUsage) => ({ day, used, limit, syncedAt });

/**
 * Add what the data requests since the last call cost to today's count. Returns the new count — null when
 * nothing was spent or the storage could not be reached (the candles are served all the same).
 */
export async function settleFxCredits(): Promise<FxDayUsage | null> {
  const n = takeFxSpent();
  if (n <= 0) return null;
  try {
    const cur = asFxUsage((await kvGet([FX_USAGE_KEY]))[0]);
    const next = { ...cur, used: cur.used + n };
    await kvSet(FX_USAGE_KEY, stored(next));
    return next;
  } catch (err) {
    console.error("[forex usage] not counted", err);
    return null;
  }
}

/** Replace today's count with the provider's own figure */
export async function syncFxUsage(real: FxUsage): Promise<FxDayUsage> {
  takeFxSpent(); // the provider's figure already holds them
  const now = Date.now();
  const next: FxDayUsage = { ...asFxUsage(null, now), used: real.dayUsed, limit: real.dayLimit > 0 ? real.dayLimit : FX_DAY_CREDITS, syncedAt: now };
  await kvSet(FX_USAGE_KEY, stored(next));
  return next;
}
