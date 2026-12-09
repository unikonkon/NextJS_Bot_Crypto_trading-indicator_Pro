/**
 * Server settings of the signal alerts (environment variables). Server only.
 *
 *   ALERTS_PASSWORD            typed once on each device that manages alerts
 *   CRON_SECRET                the scheduler calls /api/alerts/cron?key=<this> every minute
 *   UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN   (or KV_REST_API_URL / KV_REST_API_TOKEN) — storage
 *   VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY                Web Push  (VAPID_SUBJECT optional)
 *   TELEGRAM_BOT_TOKEN         Telegram
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { ServerStatus } from "./types";

const v = (name: string) => process.env[name]?.trim() || "";

export function alertsEnv() {
  return {
    password: v("ALERTS_PASSWORD"),
    cronSecret: v("CRON_SECRET"),
    upstashUrl: (v("UPSTASH_REDIS_REST_URL") || v("KV_REST_API_URL")).replace(/\/+$/, ""),
    upstashToken: v("UPSTASH_REDIS_REST_TOKEN") || v("KV_REST_API_TOKEN"),
    vapidPublic: v("VAPID_PUBLIC_KEY"),
    vapidPrivate: v("VAPID_PRIVATE_KEY"),
    vapidSubject: v("VAPID_SUBJECT"),
    telegramToken: v("TELEGRAM_BOT_TOKEN"),
    telegramApi: (v("TELEGRAM_API_BASE") || "https://api.telegram.org").replace(/\/+$/, ""),
    /** On Vercel a local file would vanish between calls — storage must be Upstash there */
    hosted: !!v("VERCEL"),
  };
}

export function storageKind(): ServerStatus["storage"] {
  const e = alertsEnv();
  if (e.upstashUrl && e.upstashToken) return "upstash";
  return e.hosted ? null : "file";
}

export function serverStatus(): ServerStatus {
  const e = alertsEnv();
  const push = !!e.vapidPublic && !!e.vapidPrivate;
  return {
    storage: storageKind(),
    password: !!e.password,
    cron: !!e.cronSecret,
    push,
    vapidPublicKey: push ? e.vapidPublic : null,
    telegram: !!e.telegramToken,
  };
}

/** Constant-time comparison of a secret (false when either side is empty) */
export function sameSecret(given: string | null | undefined, expected: string): boolean {
  if (!given || !expected) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}
