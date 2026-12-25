import type { Bars, ComputeContext, ExitReason, FillMode, ParamDef, Params, TradeMode } from "../types";

/** Position a self-managed strategy holds, as its own rules see it (before any filter) */
export interface HeldPosition {
  side: 1 | -1;
  entry: number;
  /** Bar the entry was decided on */
  decided: number;
  /** Bar it was filled on */
  from: number;
  /** Highest / lowest close since the entry (the entry price counts) */
  topClose: number;
  lowClose: number;
  /** Stop price checked inside the bars (null = none) */
  stop: number | null;
}

interface Rules {
  fill: FillMode;
  /** Side to open at the close of bar i — asked while flat or closing */
  entry(i: number): 0 | 1 | -1;
  /** Close at bar i? (decided at its close) */
  exit(i: number, p: HeldPosition): boolean;
  /** Fixed stop price for a new position */
  stop?(p: HeldPosition): number | null;
  /** Texts for the trade list */
  say: {
    entry(i: number, side: 1 | -1): string;
    exit(i: number, p: HeldPosition): string;
    stop?(price: number, p: HeldPosition): string;
    hold?(i: number, p: HeldPosition): string;
    wait?(i: number): string;
  };
}

export interface MachineResult {
  exposure: number[];
  exitFill: (number | null)[];
  exitWhy: (ExitReason | null)[];
  reason: (string | null)[];
  /** Stop price in force per bar */
  stop: (number | null)[];
}

/** Turns "enter when… leave when…" rules into the target position per bar. Every decision uses bars up to its own close only. */
export function runMachine(b: Bars, ctx: ComputeContext, rules: Rules): MachineResult {
  const n = b.length;
  const out: MachineResult = {
    exposure: new Array(n).fill(0), exitFill: new Array(n).fill(null), exitWhy: new Array(n).fill(null),
    reason: new Array(n).fill(null), stop: new Array(n).fill(null),
  };
  const nextOpen = rules.fill === "nextOpen";
  let pos: HeldPosition | null = null;
  let want: 0 | 1 | -1 = 0;
  const open = (i: number, price: number, side: 1 | -1, decided: number) => {
    pos = { side, entry: price, decided, from: i, topClose: price, lowClose: price, stop: null };
    pos.stop = rules.stop?.(pos) ?? null;
  };

  for (let i = Math.max(0, ctx.startIndex); i < n; i++) {
    if (nextOpen) {
      if (pos && want !== (pos as HeldPosition).side) pos = null;
      if (!pos && want !== 0) open(i, b.open[i], want, i - 1);
    }
    const p = pos as HeldPosition | null;
    let stopped = false;
    if (p) {
      out.stop[i] = p.stop;
      const first = nextOpen ? p.from : p.from + 1;
      if (p.stop !== null && i >= first && (p.side === 1 ? b.low[i] <= p.stop : b.high[i] >= p.stop)) {
        const price = p.side === 1 ? Math.min(b.open[i], p.stop) : Math.max(b.open[i], p.stop);
        out.exitFill[i] = price;
        out.exitWhy[i] = "stopLoss";
        out.reason[i] = rules.say.stop?.(price, p) ?? null;
        pos = null;
        stopped = true;
      }
    }
    let side: 0 | 1 | -1 = 0;
    const held = pos as HeldPosition | null;
    if (held) {
      side = held.side;
      held.topClose = Math.max(held.topClose, b.close[i]);
      held.lowClose = Math.min(held.lowClose, b.close[i]);
      if (rules.exit(i, held)) {
        side = 0;
        out.reason[i] = rules.say.exit(i, held);
      } else out.reason[i] = rules.say.hold?.(i, held) ?? null;
    }
    if (side === 0) {
      side = rules.entry(i);
      if (side !== 0) {
        // The bar both closed a position and opened the other side: keep both explanations
        const text = rules.say.entry(i, side);
        out.reason[i] = stopped || held ? `${out.reason[i]} · ${text}` : text;
      } else if (!held && !stopped) out.reason[i] = rules.say.wait?.(i) ?? null;
    }
    if (!nextOpen && side !== (held?.side ?? 0)) {
      pos = null;
      if (side !== 0) open(i, b.close[i], side, i);
    }
    out.exposure[i] = side;
    want = side;
  }
  return out;
}

/** Trade direction as a setting of the strategy itself (self-managed strategies do not follow the page's Long / Short switch) */
export const DIRECTION_PARAM: ParamDef = {
  key: "direction", label: "ทิศทาง", hint: "Spot ซื้อได้อย่างเดียว ชอร์ตต้องใช้ Futures", default: 0, min: 0, max: 2, step: 1,
  options: ["ซื้ออย่างเดียว", "ชอร์ตอย่างเดียว", "ทั้งซื้อและชอร์ต"],
};
export const DIRECTIONS: TradeMode[] = ["long", "short", "both"];
export const directionOf = (p: Params): TradeMode => DIRECTIONS[Math.round(p.direction ?? 0)] ?? "long";

export const fmtLevel = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: v >= 1000 ? 0 : v >= 1 ? 2 : 6 });
