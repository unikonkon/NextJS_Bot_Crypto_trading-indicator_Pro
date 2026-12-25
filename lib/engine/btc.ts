import { sma } from "./math";
import { BTC_FILTER, type Bars } from "./types";

const DAY = 86_400_000;
/** Daily BTC candles needed before the first chart bar */
export const BTC_WARM_DAYS = BTC_FILTER.length + 5;

/**
 * BTC filter per chart bar: +1 while BTC's last closed daily candle is above its 200-day average, −1 while it is
 * below, 0 when it is not known (too little history, or a hole in the data) — no entries there.
 */
export function btcGate(ltf: Bars, btc: Bars, ltfMinutes: number): Int8Array {
  const avg = sma(btc.close, BTC_FILTER.length);
  const ms = Math.max(1, ltfMinutes) * 60_000;
  const out = new Int8Array(ltf.length);
  let j = -1;
  for (let i = 0; i < ltf.length; i++) {
    const end = ltf.time[i] + ms;
    while (j + 1 < btc.length && btc.time[j + 1] + DAY <= end) j++;
    const m = j < 0 ? null : avg[j];
    if (m === null || end - (btc.time[j] + DAY) > 2 * DAY) continue;
    out[i] = btc.close[j] > m ? 1 : -1;
  }
  return out;
}
