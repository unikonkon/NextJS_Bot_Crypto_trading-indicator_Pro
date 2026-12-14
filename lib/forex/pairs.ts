/**
 * Currency pairs of the Forex pages. Pure — shared by the server (data, alerts) and the pages.
 *
 * `id` ("EURUSD") is what is stored and shown; `symbol` ("EUR/USD") is what the data provider is asked for.
 * A pip is the unit results are quoted in: 0.0001 for most pairs, 0.01 for yen pairs, 0.10 USD for gold.
 */
export type FxGroup = "major" | "cross" | "metal";

export interface FxPair {
  id: string;
  symbol: string;
  base: string;
  quote: string;
  group: FxGroup;
  /** Price of one pip */
  pip: number;
  /** Decimals a price is shown with (one more than a pip, like brokers quote) */
  digits: number;
  /** Units of the base in one standard lot */
  contract: number;
  /**
   * Starting value of the cost of one round trip in pips (spread of a commission-free retail account in the
   * main sessions). Only a default for the backtest — every broker differs, the page lets it be changed.
   */
  spread: number;
}

const fx = (base: string, quote: string, group: FxGroup, spread: number): FxPair => {
  const jpy = quote === "JPY";
  return { id: base + quote, symbol: `${base}/${quote}`, base, quote, group, pip: jpy ? 0.01 : 0.0001, digits: jpy ? 3 : 5, contract: 100_000, spread };
};

export const FX_PAIRS: FxPair[] = [
  fx("EUR", "USD", "major", 0.8),
  fx("GBP", "USD", "major", 1.2),
  fx("USD", "JPY", "major", 1.0),
  fx("USD", "CHF", "major", 1.3),
  fx("AUD", "USD", "major", 1.0),
  fx("USD", "CAD", "major", 1.5),
  fx("NZD", "USD", "major", 1.5),
  fx("EUR", "GBP", "cross", 1.2),
  fx("EUR", "JPY", "cross", 1.6),
  fx("GBP", "JPY", "cross", 2.5),
  fx("AUD", "JPY", "cross", 1.8),
  fx("EUR", "CHF", "cross", 1.8),
  // Gold: one lot is 100 ounces, a pip is 0.10 USD
  { id: "XAUUSD", symbol: "XAU/USD", base: "XAU", quote: "USD", group: "metal", pip: 0.1, digits: 2, contract: 100, spread: 3 },
];

export const FX_GROUP_LABELS: Record<FxGroup, string> = { major: "คู่หลัก", cross: "คู่ไขว้", metal: "โลหะ" };

export function fxPair(id: string | null | undefined): FxPair | undefined {
  return FX_PAIRS.find((p) => p.id === id);
}

export const fxLabel = (p: FxPair) => p.symbol;

export function fmtFx(price: number, pair: FxPair): string {
  if (!Number.isFinite(price)) return "—";
  return price.toLocaleString("en-US", { minimumFractionDigits: pair.digits, maximumFractionDigits: pair.digits });
}

/** "+23.5", "−8.0" */
export function fmtPips(pips: number, dec = 1): string {
  if (!Number.isFinite(pips)) return "—";
  return `${pips > 0 ? "+" : pips < 0 ? "−" : ""}${Math.abs(pips).toFixed(dec)}`;
}
