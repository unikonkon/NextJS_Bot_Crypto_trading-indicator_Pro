/**
 * What the crypto pages start with on a new device — and what "use the new defaults" sets on one that already has
 * settings. The Forex pages keep the engine's own `DEFAULT_CONFIG`.
 */
import { DEFAULT_CONFIG, REAL_SLIPPAGE, type BacktestConfig, type Params } from "@/lib/engine/types";
import type { Interval } from "@/lib/types/kline";

const YEAR = 365 * 86_400_000;

/** Buy only (what Spot can do), no new trade against the daily trend, no stop, full money — and a price a little worse than the signal's, as in real trading */
export const CRYPTO_CONFIG: BacktestConfig = {
  ...DEFAULT_CONFIG,
  mode: "long",
  slippagePct: REAL_SLIPPAGE,
  htf: { enabled: true, interval: "1d", indicator: "ema_cross", params: {} },
};
export const CRYPTO_STRATEGY = "keltner_breakout";
export const CRYPTO_INTERVAL: Interval = "4h";

/** Start of the first test: two years back, on a whole day so later visits ask for the same bars */
export const twoYearsAgo = () => Math.floor((Date.now() - 2 * YEAR) / 86_400_000) * 86_400_000;

/** The period the tables worked out ahead cover */
export const fiveYearsAgo = () => Math.floor((Date.now() - 5 * YEAR) / 86_400_000) * 86_400_000;

/** What the pages started with before — written out for a device that relied on it, so nothing moves by itself */
const OLD = { strategy: "supertrend", interval: "1h" as Interval, config: DEFAULT_CONFIG };

const MARK = "klines.defaults";
const HINT = "klines.newDefaultsHint";
const USED = ["klines.strategy", "klines.params", "klines.config", "klines.interval", "klines.limit", "klines.rangeFrom"];

/**
 * Once per device, before a page reads its settings: a device used before keeps the setup it had (the old defaults
 * are written into the settings it never touched), a new one gets the new defaults and two years of data.
 */
export function prepareDefaults() {
  try {
    const ls = window.localStorage;
    if (ls.getItem(MARK)) return;
    if (USED.some((k) => ls.getItem(k) !== null)) {
      if (ls.getItem("klines.strategy") === null) ls.setItem("klines.strategy", JSON.stringify(OLD.strategy));
      if (ls.getItem("klines.interval") === null) ls.setItem("klines.interval", JSON.stringify(OLD.interval));
      const raw = ls.getItem("klines.config");
      ls.setItem("klines.config", JSON.stringify({ ...OLD.config, ...(raw ? (JSON.parse(raw) as Partial<BacktestConfig>) : {}) }));
      ls.setItem(HINT, "true");
      ls.setItem(MARK, JSON.stringify("old"));
    } else {
      ls.setItem("klines.rangeFrom", String(twoYearsAgo()));
      ls.setItem("klines.rangeAuto", "true");
      ls.setItem(MARK, JSON.stringify("new"));
    }
  } catch {
    /* storage blocked — the page runs on its built-in defaults */
  }
}

/** Is the chart already on the new defaults? (nothing to offer then) */
export function onNewDefaults(strategyId: string, params: Params, own: Params, config: BacktestConfig, interval: Interval): boolean {
  return strategyId === CRYPTO_STRATEGY && interval === CRYPTO_INTERVAL
    && Object.entries(own).every(([k, v]) => params[k] === v)
    && config.mode === "long" && config.htf.enabled && config.htf.indicator === "ema_cross" && config.htf.interval === "1d"
    && !config.btcFilter && config.sizing !== "calm" && config.stopLoss.kind === "none";
}
