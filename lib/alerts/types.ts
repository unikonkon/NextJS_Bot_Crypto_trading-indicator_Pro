/**
 * Signal alerts — the server follows a strategy on closed candles and sends a notification when the
 * position it holds changes. Types shared by the server (lib/alerts, /api/alerts) and the /alerts page.
 *
 * Nothing is traded here and no Binance key is involved: an alert only says what the strategy does.
 */
import type { BtcHold } from "@/lib/btc-hold";
import type { Side } from "@/lib/engine/types";
import type { BotPreset } from "@/lib/trading/presets";

/** Same meaning as the bot's market: on Spot a Short target counts as "hold nothing" */
export type AlertMarket = "spot" | "futures";

export const MAX_WATCHES = 10;
/** Coins in one basket, and in all watches together (each coin is evaluated on its own) */
export const MAX_WATCH_COINS = 20;
export const MAX_ALL_COINS = 40;
export const MAX_DEVICES = 10;
/** Enough to follow each watched strategy over several trades (the page filters the list by strategy) */
export const MAX_LOG = 200;

/** One strategy the server follows */
export interface AlertWatch {
  id: string;
  createdAt: number;
  preset: BotPreset;
  market: AlertMarket;
  paused: boolean;
  /** Pairs followed together as one basket with the same setup (missing = `preset.symbol` only) — see lib/alerts/units */
  coins?: string[];
  /**
   * Not a strategy but one rule for a whole set of coins: hold them while BTC is above its long average.
   * Only BTC is looked at (`preset` is a stand-in for it), so this counts as one coin and sends one message.
   */
  btcHold?: BtcHold;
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
  /**
   * The alert that opened the position held now: its price and time. null when nothing is held, or when the
   * position was already held when the server started following (no entry alert was sent for it).
   * Optional: states stored before this field existed do not have it.
   */
  entry?: { price: number; time: number } | null;
  /** Positions closed by an alert since the strategy was added (kept while it is paused) */
  stats?: WatchStats;
}

/**
 * Running result of a watched strategy, counted from alert to alert: entry at the price in the entry alert,
 * exit at the price in the closing alert, every position the same size, before fees.
 */
export interface WatchStats {
  trades: number;
  wins: number;
  /** Sum of the positions' results in % */
  pct: number;
}

export const NO_STATS: WatchStats = { trades: 0, wins: 0, pct: 0 };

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

/**
 * What a signal alert said, as data — the /alerts page pairs entries with their exits from this
 * (lib/alerts/history) to show what each position has made.
 */
export interface LogSignal {
  symbol: string;
  interval: string;
  /** Indicator name */
  name: string;
  market: AlertMarket;
  from: Side | null;
  to: Side | null;
  /** Price a market order would have got when the alert was sent */
  price: number;
  /** Stop levels of the position that was opened (null: none, or the alert closed a position) */
  sl: number | null;
  tp: number | null;
  /** Higher-timeframe filter of the strategy and its direction then: +1 Long only, −1 Short only, 0 unknown */
  htf: { label: string; state: number } | null;
  /** Result in % of the position this alert closed (absent: it closed none, or its entry alert is unknown) */
  closedPct?: number;
  /** The strategy's running result right after this alert */
  total?: WatchStats;
}

export interface AlertLog {
  id: string;
  time: number;
  kind: "signal" | "error" | "test";
  title: string;
  body: string;
  watchId?: string;
  /** Signal alerts only — entries stored before this field existed are read from their text instead */
  signal?: LogSignal;
  /** A `btcHold` watch: BTC went above (true) or below its line */
  above?: boolean;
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
  /** `state` belongs to a single watch; a basket has one per pair in `coinStates` */
  watches: (AlertWatch & { state: WatchState | null; coinStates?: Record<string, WatchState | null> })[];
  devices: { id: string; label: string; addedAt: number; current: boolean }[];
  telegram: TelegramChat[];
  telegramBot: string | null;
  log: AlertLog[];
  /** Last call of the scheduler */
  tick: { at: number; ms: number } | null;
  now: number;
}

export const SIDE_TEXT = (s: Side | null) => (s === "long" ? "Long" : s === "short" ? "Short" : "ว่าง");
