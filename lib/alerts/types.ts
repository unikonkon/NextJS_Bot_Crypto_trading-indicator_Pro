/**
 * Signal alerts — the server follows a strategy on closed candles and sends a notification when the
 * position it holds changes. Types shared by the server (lib/alerts, /api/alerts) and the /alerts page.
 *
 * Nothing is traded here and no Binance key is involved: an alert only says what the strategy does.
 */
import type { Side } from "@/lib/engine/types";
import type { BotPreset } from "@/lib/trading/presets";

/** Same meaning as the bot's market: on Spot a Short target counts as "hold nothing" */
export type AlertMarket = "spot" | "futures";

export const MAX_WATCHES = 10;
export const MAX_DEVICES = 10;
export const MAX_LOG = 40;

/** One strategy the server follows */
export interface AlertWatch {
  id: string;
  createdAt: number;
  preset: BotPreset;
  market: AlertMarket;
  paused: boolean;
}

/** What the server knows about a watch after its last evaluation */
export interface WatchState {
  /** false until the first evaluation — the position found then is adopted without a notification */
  primed: boolean;
  target: Side | null;
  /** Entry of the position the strategy holds (null when it holds nothing) */
  since: { time: number; price: number } | null;
  /** Open time of the first evaluated candle — fixed, so the followed backtest state does not shift */
  anchor: number | null;
  /** Open time of the last closed candle that was evaluated */
  lastBar: number;
  lastClose: number | null;
  /** When the candle in progress closes (ms) — the watch is evaluated again right after */
  nextBarAt: number;
  checkedAt: number | null;
  /** When the target last changed (a notification was sent) */
  changedAt: number | null;
  /** Evaluations failed in a row */
  fails: number;
  error: string | null;
  /** After a failure: not before this time */
  retryAt: number;
}

/** A browser / home-screen app subscribed to Web Push */
export interface PushDevice {
  id: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  label: string;
  addedAt: number;
}

export interface TelegramChat {
  id: number;
  name: string;
  addedAt: number;
}

export interface Channels {
  push: PushDevice[];
  telegram: TelegramChat[];
  /** Pending "/start <code>" link */
  link: { code: string; at: number } | null;
  /** Username of the Telegram bot (cached from getMe) */
  bot: string | null;
}

export interface Delivery {
  push: number;
  telegram: number;
  failed: number;
}

export interface AlertLog {
  id: string;
  time: number;
  kind: "signal" | "error" | "test";
  title: string;
  body: string;
  watchId?: string;
  sent: Delivery;
}

/** What is configured on the server (no secrets) — GET /api/alerts */
export interface ServerStatus {
  storage: "upstash" | "file" | null;
  password: boolean;
  cron: boolean;
  push: boolean;
  vapidPublicKey: string | null;
  telegram: boolean;
}

/** Everything the /alerts page shows — POST /api/alerts { action: "view" } */
export interface AlertsView {
  watches: (AlertWatch & { state: WatchState | null })[];
  devices: { id: string; label: string; addedAt: number; current: boolean }[];
  telegram: TelegramChat[];
  telegramBot: string | null;
  log: AlertLog[];
  /** Last call of the scheduler */
  tick: { at: number; ms: number } | null;
  now: number;
}

export const SIDE_TEXT = (s: Side | null) => (s === "long" ? "Long" : s === "short" ? "Short" : "ว่าง");
