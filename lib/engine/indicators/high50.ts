import { defineIndicator } from "../types";
import { atr, ema, highest, lowest, COLORS } from "../math";
import { DIRECTION_PARAM, directionOf, fmtLevel as f, runMachine } from "./position-machine";

/** New closing high of N bars in an up trend, sold when the close falls K × ATR from the best close since the entry */
export default defineIndicator({
  id: "high50_trail",
  name: "Donchian 50 + ATR Trail",
  category: "trend",
  source: "v7",
  longRule: "ราคาปิดสูงสุดในรอบ 50 แท่ง ตอนที่เส้นเฉลี่ยสั้นอยู่เหนือเส้นเฉลี่ยยาว",
  shortRule: "ราคาปิดต่ำสุดในรอบ 50 แท่ง ตอนที่เส้นเฉลี่ยสั้นอยู่ใต้เส้นเฉลี่ยยาว",
  longExitRule: "ราคาปิดร่วงจากราคาปิดสูงสุดเกินระยะที่ตั้งไว้",
  shortExitRule: "ราคาปิดเด้งจากราคาปิดต่ำสุดเกินระยะที่ตั้งไว้",
  description:
    "ยอดใหม่ 50 วัน แล้วเลื่อนจุดขายตามราคา: ซื้อเมื่อปิดสูงสุดในรอบ 50 แท่งและเส้นเฉลี่ยสั้นอยู่เหนือเส้นยาว " +
    "จุดขายเลื่อนขึ้นตามราคาปิดสูงสุด ห่าง 3 เท่าของระยะแกว่งเฉลี่ย · ผู้เขียนกฎออกแบบไว้สำหรับกราฟวันและหลายตลาดพร้อมกัน",
  minBars: 101,
  warmupBars: (p) => Math.max(p.entry, p.slow, p.atrLength) + 1,
  params: [
    { key: "entry", label: "ยอดใหม่กี่แท่ง", default: 50, min: 5, max: 300, step: 1 },
    { key: "multiplier", label: "จุดขายห่างยอด (× ATR)", hint: "ห่างขึ้น = ทนการย่อได้มากขึ้น แต่คืนกำไรมากขึ้น", default: 3, min: 0.5, max: 12, step: 0.5 },
    { key: "fast", label: "เส้นเฉลี่ยสั้น (EMA)", default: 50, min: 2, max: 300, step: 1 },
    { key: "slow", label: "เส้นเฉลี่ยยาว (EMA)", default: 100, min: 3, max: 500, step: 1 },
    { key: "atrLength", label: "ATR Length", default: 100, min: 5, max: 300, step: 1 },
    DIRECTION_PARAM,
  ],
  validate: (p) => (p.fast < p.slow ? null : "เส้นเฉลี่ยสั้นต้องสั้นกว่าเส้นเฉลี่ยยาว"),
  engine: (p) => ({ kind: "exposure", direction: directionOf(p), fill: "nextOpen" }),
  defaultFill: "nextOpen",
  compute: (b, p, ctx) => {
    const c = b.close;
    const fast = ema(c, p.fast), slow = ema(c, p.slow), a = atr(b.klines, p.atrLength);
    const top = highest(c, p.entry), low = lowest(c, p.entry);
    const mode = directionOf(p);
    const line: (number | null)[] = new Array(b.length).fill(null);
    const run = runMachine(b, ctx, {
      fill: "nextOpen",
      entry: (i) => {
        const e1 = fast[i], e2 = slow[i], hi = top[i], lo = low[i];
        if (i < p.entry || a[i] === null || e1 === null || e2 === null || hi === null || lo === null) return 0;
        if (mode !== "short" && e1 > e2 && c[i] >= hi) return 1;
        if (mode !== "long" && e1 < e2 && c[i] <= lo) return -1;
        return 0;
      },
      exit: (i, q) => {
        const at = q.side === 1 ? q.topClose - p.multiplier * (a[i] as number) : q.lowClose + p.multiplier * (a[i] as number);
        line[i] = at;
        return q.side === 1 ? c[i] < at : c[i] > at;
      },
      say: {
        entry: (i, s) => `ปิด ${f(c[i])} ${s === 1 ? "สูงสุด" : "ต่ำสุด"}ในรอบ ${p.entry} แท่ง และเส้นสั้นอยู่${s === 1 ? "เหนือ" : "ใต้"}เส้นยาว`,
        exit: (i, q) => q.side === 1
          ? `ปิด ${f(c[i])} ต่ำกว่าจุดขาย ${f(line[i]!)} (ห่างยอด ${f(q.topClose)} เกิน ${p.multiplier} เท่าของระยะแกว่ง)`
          : `ปิด ${f(c[i])} สูงกว่าจุดออก ${f(line[i]!)} (ห่างก้น ${f(q.lowClose)} เกิน ${p.multiplier} เท่าของระยะแกว่ง)`,
        hold: (i) => `ถืออยู่ จุดออกตอนนี้ ${f(line[i]!)}`,
        wait: (i) => (fast[i] === null || slow[i] === null ? "ข้อมูลยังไม่พอ" : `รอปิด${mode === "short" ? "ต่ำสุด" : "สูงสุด"}ในรอบ ${p.entry} แท่ง`),
      },
    });
    return { ...run, line, fast, slow };
  },
  signals: (r) => new Int8Array(r.exposure.length),
  exposure: (r) => ({ exposure: r.exposure }),
  reasons: (r) => r.reason,
  plot: (r) => ({
    overlays: [
      { kind: "line", title: "เส้นสั้น", color: COLORS.blue, values: r.fast },
      { kind: "line", title: "เส้นยาว", color: COLORS.amber, values: r.slow },
      { kind: "line", title: "จุดขายที่เลื่อนตาม", color: COLORS.down, values: r.line, width: 2 },
    ],
  }),
});
