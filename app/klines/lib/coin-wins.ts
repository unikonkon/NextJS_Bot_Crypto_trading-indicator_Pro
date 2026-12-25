/** "This style made money on 13 of 20 coins": the lookup into the table worked out ahead (see coin-wins-data) */
import { directionOf } from "@/lib/engine/indicators/position-machine";
import { normalizeHtf } from "@/lib/engine/htf";
import { engineOf, getIndicator, htfApplies, htfIndicator, normalizeParams } from "@/lib/engine/registry";
import { DEFAULT_CONFIG, REAL_LONG_HOLD, REAL_SLIPPAGE, type BacktestConfig, type Params } from "@/lib/engine/types";
import { INTERVAL_MINUTES, type Interval } from "@/lib/types/kline";
import { WINS_HOLD, WINS_SLIP } from "./coin-wins-cost";
import { WINS_DATA } from "./coin-wins-data";
import { hasDirection, styleOf, withMode } from "./styles";

/** Large coins of different kinds that have traded on Binance for the whole period */
export const WINS_COINS = ["BTC", "ETH", "BNB", "SOL", "XRP", "DOGE", "ADA", "TRX", "LINK", "AVAX", "XLM", "BCH", "LTC", "DOT", "NEAR", "UNI", "FIL", "ATOM", "ETC", "ALGO"];
export const WINS_PERIOD = "5 ปี ถึง ธ.ค. 2026";

const MODES = ["long", "short", "both"] as const;
const STOPS = [0, 2, 4, 6];

/** The table worked out with these costs, or null when there is none */
function tableFor(c: BacktestConfig, mode: BacktestConfig["mode"]): Record<string, Record<string, string>> | null {
  if (c.feesPct !== DEFAULT_CONFIG.feesPct) return null;
  // Shorts pay no holding cost, so it changes nothing for them
  const hold = mode === "short" ? 0 : c.longHoldPct ?? 0;
  if (c.slippagePct === 0) return hold === 0 ? WINS_DATA : null;
  if (c.slippagePct !== REAL_SLIPPAGE) return null;
  return hold === 0 ? WINS_SLIP : hold === REAL_LONG_HOLD ? WINS_HOLD : null;
}

/** Where a setup sits in the tables worked out ahead (coin-wins-data, months-data); null = its dial or filter is not in them */
export function tablePlace(indicatorId: string, given: Params, config: BacktestConfig, interval: Interval): { dial: number; mode: number; filter: number; own: boolean } | null {
  const style = styleOf(indicatorId);
  const def = getIndicator(indicatorId);
  if (!style || !def) return null;
  const params = normalizeParams(def, given);
  const mode = hasDirection(def) ? directionOf(params) : config.mode;
  const dial = style.dial.findIndex((d) => same(normalizeParams(def, withMode(def, normalizeParams(def, d), config, mode).params), params));
  if (dial < 0) return null;
  const htf = normalizeHtf(config.htf);
  const trend = htfApplies(htf, INTERVAL_MINUTES[interval]);
  if (trend) {
    const f = htfIndicator(htf);
    if (f.def.id !== "ema_cross" || f.filter.interval !== (interval === "1d" ? "1w" : "1d") || !same(normalizeParams(f.def, {}), f.params)) return null;
  }
  return { dial, mode: MODES.indexOf(mode), filter: trend ? (config.btcFilter ? 2 : 1) : config.btcFilter ? 3 : 0, own: engineOf(def, params).kind === "exposure" };
}

const same = (a: Params, b: Params) => Object.keys(a).every((k) => a[k] === b[k]);

/** Coins out of 20 that ended with a profit under this setup, or null when it is not one that was worked out */
export function coinWins(indicatorId: string, given: Params, config: BacktestConfig, interval: Interval): number | null {
  const p = tablePlace(indicatorId, given, config, interval);
  if (!p) return null;
  const table = tableFor(config, MODES[p.mode])?.[indicatorId]?.[interval];
  if (!table) return null;
  let stop = 0;
  // A style that sells by its own rules does not use these
  if (!p.own) {
    const off = (r: BacktestConfig["stopLoss"]) => r.kind === "none" || !(r.value > 0);
    if (config.fill !== "auto" || !config.exitOnOpposite || !off(config.takeProfit) || !off(config.trailing)) return null;
    if (!off(config.stopLoss)) stop = config.stopLoss.kind === "atr" ? STOPS.indexOf(config.stopLoss.value) : -1;
    if (stop < 0) return null;
  }
  const at = (((p.dial * MODES.length + p.mode) * 4 + p.filter) * STOPS.length + stop) * 2 + (config.sizing === "calm" ? 1 : 0);
  const n = parseInt(table[at], 36);
  return Number.isFinite(n) ? n : null;
}
