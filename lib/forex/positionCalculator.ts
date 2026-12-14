/**
 * Position size for a forex trade: how many lots risk a chosen share of the account when the stop-loss is
 * a given number of pips away. Pure. The account is in USD.
 *
 *   pip value of 1 lot (in the quote currency) = pip × contract        EUR/USD: 0.0001 × 100,000 = 10 USD
 *   … in USD = that × (USD per 1 unit of the quote currency)           USD/JPY at 160: 1,000 JPY / 160 = 6.25 USD
 *   lots = risk in USD ÷ (stop-loss pips × pip value of 1 lot in USD)  rounded down to 0.01 lot
 */
import { fxPair, type FxPair } from "./pairs";

/**
 * Where the USD value of the quote currency comes from:
 *   "usd"     the quote is USD — it is 1
 *   "self"    the base is USD (USD/JPY) — it is 1 ÷ the pair's own price
 *   a pair    a cross (EUR/GBP → GBP/USD, EUR/JPY → USD/JPY): that pair's price, inverted when USD is its base
 */
export function quoteSource(pair: FxPair): "usd" | "self" | { pair: FxPair; invert: boolean } | null {
  if (pair.quote === "USD") return "usd";
  if (pair.base === "USD") return "self";
  const direct = fxPair(`${pair.quote}USD`);
  if (direct) return { pair: direct, invert: false };
  const inverse = fxPair(`USD${pair.quote}`);
  return inverse ? { pair: inverse, invert: true } : null;
}

export interface LotInput {
  pair: FxPair;
  /** Current price of the pair */
  price: number;
  /** USD per 1 unit of the pair's quote currency (see quoteSource) */
  quoteUsd: number;
  balance: number;
  /** % of the balance lost when the stop-loss is hit */
  riskPct: number;
  stopPips: number;
  /** 100 = 1:100 */
  leverage: number;
}

export interface LotResult {
  lots: number;
  units: number;
  /** USD one pip is worth at 1 lot / at this position */
  pipValueLot: number;
  pipValue: number;
  /** USD lost at the stop-loss with the rounded size (a little under the asked risk) */
  riskUsd: number;
  /** USD the broker holds for the position */
  margin: number;
  marginPct: number;
}

export function calcLot(i: LotInput): LotResult | null {
  const { pair } = i;
  if (!(i.price > 0) || !(i.quoteUsd > 0) || !(i.balance > 0) || !(i.riskPct > 0) || !(i.stopPips > 0) || !(i.leverage > 0)) return null;
  const pipValueLot = pair.pip * pair.contract * i.quoteUsd;
  const lots = Math.floor(((i.balance * i.riskPct) / 100 / (i.stopPips * pipValueLot)) * 100 + 1e-9) / 100;
  const units = lots * pair.contract;
  const pipValue = pipValueLot * lots;
  // Notional in USD: units of the base × its USD price (price in quote currency × USD per quote unit)
  const margin = (units * i.price * i.quoteUsd) / i.leverage;
  return { lots, units, pipValueLot, pipValue, riskUsd: pipValue * i.stopPips, margin, marginPct: (margin / i.balance) * 100 };
}
