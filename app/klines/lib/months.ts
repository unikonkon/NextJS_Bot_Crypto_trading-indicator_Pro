/** "What does this style do in a rising, flat or falling month": the lookup into months-data */
import type { BacktestConfig, Params } from "@/lib/engine/types";
import type { Interval } from "@/lib/types/kline";
import { tablePlace } from "./coin-wins";
import { MONTHS_DATA } from "./months-data";

/** Average result of a month in which the coin rose more than 10%, moved less, or fell more than 10%, % */
export type MonthResult = [up: number, flat: number, down: number];

/** Of this setup without its stop and with full money (what the table was worked out with); null when it is not in the table */
export function monthsOf(indicatorId: string, params: Params, config: BacktestConfig, interval: Interval): MonthResult | null {
  const p = tablePlace(indicatorId, params, config, interval);
  const table = p && MONTHS_DATA[indicatorId]?.[interval];
  if (!table) return null;
  const at = ((p.dial * 3 + p.mode) * 4 + p.filter) * 6;
  return [0, 1, 2].map((k) => (parseInt(table.slice(at + k * 2, at + k * 2 + 2), 36) - 648) / 10) as MonthResult;
}
