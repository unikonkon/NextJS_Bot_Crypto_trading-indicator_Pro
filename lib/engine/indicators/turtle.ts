import { defineIndicator, type Bars, type Params } from "../types";
import { atr, highest, lowest, COLORS, type NumSeries } from "../math";
import { DIRECTION_PARAM, directionOf, fmtLevel as f, runMachine } from "./position-machine";

/** Channel of the N bars before each bar */
const before = (v: NumSeries): NumSeries => [null, ...v.slice(0, -1)];

/**
 * The original "System 1" filter: every breakout is followed on paper, whichever side and whether or not it was
 * traded. A new one is skipped when the one before it made money.
 */
function paperBreakouts(b: Bars, p: Params, up: NumSeries, down: NumSeries, exitUp: NumSeries, exitDown: NumSeries, a: NumSeries) {
  const n = b.length;
  const fresh = new Int8Array(n);
  const wonBefore = new Uint8Array(n);
  let pos: { side: 1 | -1; entry: number; stop: number | null } | null = null;
  let won = false;
  for (let i = p.entry; i < n; i++) {
    const u = up[i], l = down[i], xu = exitUp[i], xl = exitDown[i], r = a[i];
    if (r === null || u === null || l === null || xu === null || xl === null) continue;
    const c = b.close[i];
    if (pos) {
      const stopped = pos.stop !== null && (pos.side === 1 ? b.low[i] <= pos.stop : b.high[i] >= pos.stop);
      if (stopped) { won = false; pos = null; }
      else if (pos.side === 1 ? c < xl : c > xu) { won = pos.side * (c - pos.entry) > 0; pos = null; }
    }
    wonBefore[i] = won ? 1 : 0;
    if (!pos) {
      const s = c > u ? 1 : c < l ? -1 : 0;
      if (s) { pos = { side: s, entry: c, stop: p.stopAtr > 0 ? c - s * p.stopAtr * r : null }; fresh[i] = s; }
    }
  }
  return { fresh, wonBefore };
}

export default defineIndicator({
  id: "turtle_skip",
  name: "Turtle 20/10 (ข้ามรอบหลังชนะ)",
  category: "trend",
  source: "v7",
  longRule: "ราคาปิดทะลุยอด 20 แท่ง โดยที่การทะลุรอบก่อนไม่ได้กำไร หรือทะลุยอด 55 แท่ง",
  shortRule: "ราคาปิดหลุดก้น 20 แท่ง โดยที่การทะลุรอบก่อนไม่ได้กำไร หรือหลุดก้น 55 แท่ง",
  longExitRule: "ราคาปิดหลุดก้น 10 แท่ง",
  shortExitRule: "ราคาปิดทะลุยอด 10 แท่ง",
  description:
    "แบบเต่า ข้ามรอบหลังชนะ: ทะลุยอด 20 แท่งซื้อ หลุดก้น 10 แท่งขาย ตัดขาดทุนที่ 2 เท่าของระยะแกว่ง " +
    "ถ้าการทะลุรอบก่อนเพิ่งได้กำไรให้ข้ามรอบถัดไป ยกเว้นราคาทะลุยอด 55 แท่ง · ต้นฉบับใช้กับกราฟวันและลงเงินน้อยลงตอนราคาแกว่งแรง",
  minBars: 76,
  warmupBars: (p) => Math.max(p.entry, p.exit, p.failsafe) + 21,
  params: [
    { key: "entry", label: "ซื้อเมื่อทะลุยอดกี่แท่ง", default: 20, min: 5, max: 200, step: 1 },
    { key: "exit", label: "ขายเมื่อหลุดก้นกี่แท่ง", default: 10, min: 2, max: 100, step: 1 },
    { key: "skip", label: "ข้ามรอบหลังชนะ", default: 1, min: 0, max: 1, step: 1, toggle: true },
    { key: "failsafe", label: "ทะลุยอดใหญ่ ซื้อเสมอ (แท่ง)", hint: "กันพลาดรอบใหญ่ตอนที่ถูกข้าม", default: 55, min: 10, max: 300, step: 1, visibleWhen: { key: "skip", value: 1 } },
    { key: "stopAtr", label: "จุดตัดขาดทุน (× ATR 20)", hint: "0 = ไม่ตั้ง", default: 2, min: 0, max: 10, step: 0.5 },
    DIRECTION_PARAM,
  ],
  validate: (p) => (p.exit <= p.entry ? null : "ช่วงขายต้องไม่ยาวกว่าช่วงซื้อ"),
  engine: (p) => ({ kind: "exposure", direction: directionOf(p), fill: "close" }),
  compute: (b, p, ctx) => {
    const c = b.close;
    const a = atr(b.klines, 20);
    const up = before(highest(b.high, p.entry)), down = before(lowest(b.low, p.entry));
    const exitUp = before(highest(b.high, p.exit)), exitDown = before(lowest(b.low, p.exit));
    const farUp = before(highest(b.high, p.failsafe)), farDown = before(lowest(b.low, p.failsafe));
    const mode = directionOf(p);
    const skip = p.skip >= 0.5;
    const paper = skip ? paperBreakouts(b, p, up, down, exitUp, exitDown, a) : null;
    /** Side that breaks out at bar i, and by which channel */
    const breakout = (i: number): { side: 0 | 1 | -1; far: boolean } => {
      const u = up[i], l = down[i];
      if (u === null || l === null || a[i] === null) return { side: 0, far: false };
      if (!paper) return { side: c[i] > u ? 1 : c[i] < l ? -1 : 0, far: false };
      if (paper.fresh[i] && !paper.wonBefore[i]) return { side: paper.fresh[i] as 1 | -1, far: false };
      const fu = farUp[i], fl = farDown[i];
      return { side: fu !== null && c[i] > fu ? 1 : fl !== null && c[i] < fl ? -1 : 0, far: true };
    };
    const run = runMachine(b, ctx, {
      fill: "close",
      entry: (i) => {
        const s = breakout(i).side;
        return (s === 1 && mode !== "short") || (s === -1 && mode !== "long") ? s : 0;
      },
      exit: (i, q) => (q.side === 1 ? exitDown[i] !== null && c[i] < exitDown[i]! : exitUp[i] !== null && c[i] > exitUp[i]!),
      stop: (q) => (p.stopAtr > 0 && a[q.decided] !== null ? q.entry - q.side * p.stopAtr * a[q.decided]! : null),
      say: {
        entry: (i, s) => `ปิด ${f(c[i])} ${s === 1 ? "ทะลุยอด" : "หลุดก้น"} ${breakout(i).far ? p.failsafe : p.entry} แท่ง`,
        exit: (i, q) => (q.side === 1 ? `ปิด ${f(c[i])} หลุดก้น ${p.exit} แท่งที่ ${f(exitDown[i]!)}` : `ปิด ${f(c[i])} ทะลุยอด ${p.exit} แท่งที่ ${f(exitUp[i]!)}`),
        stop: (price) => `ราคาแตะจุดตัดขาดทุน ${f(price)} (${p.stopAtr} เท่าของระยะแกว่งจากราคาเข้า)`,
        hold: (_i, q) => `ถืออยู่${q.stop === null ? "" : ` จุดตัดขาดทุน ${f(q.stop)}`}`,
        wait: (i) => (paper && paper.fresh[i] && paper.wonBefore[i] ? "ข้ามรอบนี้ เพราะการทะลุรอบก่อนเพิ่งได้กำไร" : `รอทะลุ${mode === "short" ? "ก้น" : "ยอด"} ${p.entry} แท่ง`),
      },
    });
    return { ...run, up, exitDown, down, exitUp, mode };
  },
  signals: (r) => new Int8Array(r.exposure.length),
  exposure: (r) => ({ exposure: r.exposure, exitFill: r.exitFill, exitWhy: r.exitWhy }),
  reasons: (r) => r.reason,
  plot: (r) => ({
    overlays: [
      ...(r.mode !== "short" ? [
        { kind: "line" as const, title: "ยอดที่ต้องทะลุ", color: COLORS.up, values: r.up },
        { kind: "line" as const, title: "ก้นที่หลุดแล้วขาย", color: COLORS.amber, values: r.exitDown },
      ] : []),
      ...(r.mode !== "long" ? [
        { kind: "line" as const, title: "ก้นที่ต้องหลุด", color: COLORS.down, values: r.down },
        { kind: "line" as const, title: "ยอดที่ทะลุแล้วออก", color: COLORS.cyan, values: r.exitUp },
      ] : []),
      { kind: "line", title: "จุดตัดขาดทุน", color: "rgba(239,68,68,0.8)", style: 2, values: r.stop },
    ],
  }),
});
