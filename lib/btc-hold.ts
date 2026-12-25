/**
 * "Hold the whole set only while BTC is above its long average": BTC's daily close against the average of its last
 * `length` closes decides for every coin at once. Pure — used by the page (/klines/lab/btc) and the alert server.
 */

const DAY = 86_400_000;

/** Lengths the page compares, in days */
export const HOLD_LENGTHS = [50, 75, 100, 125, 150, 175, 200, 225, 250, 300] as const;
export const HOLD_DEFAULT = 200;
/** A set needs at least two coins to be a set */
export const HOLD_MIN_COINS = 2;
export const HOLD_NAME = "ถือทั้งชุดตามเส้น BTC";
export const HOLD_ID = "btc_hold";

export interface BtcHold {
  length: number;
  /** Pairs of the set, "ETHUSDT" */
  coins: string[];
}

export interface DayClose {
  /** Open time of the daily candle */
  time: number;
  close: number;
}

/** Average of the last `length` closes, itself included (null while there are too few) */
export function averageLine(closes: number[], length: number): (number | null)[] {
  let sum = 0;
  return closes.map((c, i) => {
    sum += c;
    if (i >= length) sum -= closes[i - length];
    return i >= length - 1 ? sum / length : null;
  });
}

export interface HoldNow {
  above: boolean;
  close: number;
  line: number;
  /** How far the close is from the line, % */
  gap: number;
  /** The day BTC came to this side (null: it was already there on the first day known) */
  since: DayClose | null;
  /** Last closed day */
  day: DayClose;
}

/** Where BTC stands after the last closed day (null = not enough days for the average) */
export function holdNow(btc: DayClose[], length: number): HoldNow | null {
  const line = averageLine(btc.map((k) => k.close), length);
  const i = btc.length - 1;
  const at = i >= 0 ? line[i] : null;
  if (at === null) return null;
  const side = (k: number) => btc[k].close > line[k]!;
  const above = side(i);
  let first = i;
  while (first > 0 && line[first - 1] !== null && side(first - 1) === above) first--;
  return {
    above, close: btc[i].close, line: at, gap: (btc[i].close / at - 1) * 100,
    since: first > 0 && line[first - 1] !== null ? btc[first] : null, day: btc[i],
  };
}

export interface HoldTest {
  /** 100 put in at the start: % at the close of every day, the first day included */
  curve: number[];
  hold: number[];
  /** Close time of every day */
  time: number[];
  ret: number;
  holdRet: number;
  /** Deepest fall from a high at the daily closes, % */
  dd: number;
  holdDd: number;
  /** Times the whole set was bought */
  buys: number;
  /** Share of the days the set was held, % */
  heldPct: number;
}

function worstFall(curve: number[]): number {
  let peak = 1, dd = 0;
  for (const v of curve) {
    const eq = 1 + v / 100;
    if (eq > peak) peak = eq;
    dd = Math.max(dd, (1 - eq / peak) * 100);
  }
  return dd;
}

/**
 * The rule on past days: decided and traded at the daily close, the money split equally again at every buy.
 * `cost` = part of the money lost at each buy and each sell. `coins[k][i]` = close of coin k on day i of `btc`
 * (only days from `from` on are read).
 */
export function testHold(btc: DayClose[], coins: ArrayLike<number>[], from: number, length: number, cost: number): HoldTest | null {
  const line = averageLine(btc.map((k) => k.close), length);
  const start = btc.findIndex((k) => k.time >= from);
  if (start < 0 || btc.length - start < 2 || line[start] === null || !coins.length) return null;
  const curve: number[] = [], hold: number[] = [], time: number[] = [];
  let cash = 1, buys = 0, held = 0;
  let qty: number[] | null = null;
  for (let i = start; i < btc.length; i++) {
    const above = btc[i].close > line[i]!;
    const worth = (q: number[]) => q.reduce((sum, n, k) => sum + n * coins[k][i], 0);
    if (above && !qty) {
      qty = coins.map((c) => (cash * (1 - cost)) / coins.length / c[i]);
      buys++;
    } else if (!above && qty) {
      cash = worth(qty) * (1 - cost);
      qty = null;
    }
    if (qty) held++;
    curve.push(((qty ? worth(qty) : cash) - 1) * 100);
    hold.push((coins.reduce((sum, c) => sum + c[i] / c[start], 0) / coins.length - 1) * 100);
    time.push(btc[i].time + DAY);
  }
  const last = curve.length - 1;
  return { curve, hold, time, ret: curve[last], holdRet: hold[last], dd: worstFall(curve), holdDd: worstFall(hold), buys, heldPct: (held / curve.length) * 100 };
}

/** Same rule on the same coins, in any order */
export const sameHold = (a: BtcHold, b: BtcHold) => a.length === b.length && [...a.coins].sort().join() === [...b.coins].sort().join();

/** Read from outside (an address, a request): null when it is not a usable rule */
export function readHold(length: unknown, coins: unknown, maxCoins: number): BtcHold | null {
  const n = Number(length);
  if (!(HOLD_LENGTHS as readonly number[]).includes(n) || !Array.isArray(coins)) return null;
  const list = [...new Set(coins.filter((c): c is string => typeof c === "string" && /^[A-Z0-9]{5,20}$/.test(c)))];
  return list.length >= HOLD_MIN_COINS && list.length <= maxCoins ? { length: n, coins: list } : null;
}
