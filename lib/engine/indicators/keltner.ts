import { defineIndicator } from "../types";
import { atr, ema, COLORS } from "../math";
import { fmtLevel as f } from "./position-machine";

/**
 * Keltner breakout: buy when the close leaves the channel at the top, hold until it falls back under the middle line.
 * The exit is not the opposite entry, so the signals use the exit-only codes (±2). Entries repeat on every bar that
 * closes outside the channel: a bar held back by a filter does not lose the whole move.
 */
export default defineIndicator({
  id: "keltner_breakout",
  name: "Keltner Breakout",
  category: "trend",
  source: "v7",
  longRule: "ราคาปิดทะลุกรอบบน (เส้นกลาง + ความกว้าง × ระยะแกว่ง)",
  shortRule: "ราคาปิดหลุดกรอบล่าง (เส้นกลาง − ความกว้าง × ระยะแกว่ง)",
  longExitRule: "ราคาปิดกลับลงมาต่ำกว่าเส้นกลาง",
  shortExitRule: "ราคาปิดกลับขึ้นไปเหนือเส้นกลาง",
  description: "ทะลุกรอบบนแล้วตาม: ซื้อเมื่อราคาวิ่งแรงจนปิดนอกกรอบ แล้วถือจนกว่าราคาจะปิดกลับลงมาใต้เส้นกลาง",
  minBars: 30,
  warmupBars: (p) => Math.max(30, p.length, p.atrLength),
  params: [
    { key: "length", label: "เส้นกลาง (EMA)", default: 20, min: 2, max: 300, step: 1 },
    { key: "multiplier", label: "ความกว้างของกรอบ (× ATR)", hint: "กว้างขึ้น = เทรดน้อยลง รอการวิ่งที่แรงกว่า", default: 2, min: 0.25, max: 8, step: 0.25 },
    { key: "atrLength", label: "ATR Length", default: 10, min: 2, max: 200, step: 1 },
  ],
  compute: (b, p) => {
    const mid = ema(b.close, p.length);
    const a = atr(b.klines, p.atrLength);
    const from = Math.max(30, p.length);
    const band = (k: number) => mid.map((m, i) => (i < from || m === null || a[i] === null ? null : m + k * (a[i] as number)));
    return { close: b.close, mid, upper: band(p.multiplier), lower: band(-p.multiplier) };
  },
  signals: (r, b) => {
    const out = new Int8Array(b.length);
    for (let i = 0; i < b.length; i++) {
      const c = b.close[i], u = r.upper[i], l = r.lower[i], m = r.mid[i];
      if (u === null || l === null || m === null) continue;
      out[i] = c > u ? 1 : c < l ? -1 : c < m ? -2 : c > m ? 2 : 0;
    }
    return out;
  },
  reasons: (r) => r.close.map((c, i) => {
    const u = r.upper[i], l = r.lower[i], m = r.mid[i];
    if (u === null || l === null || m === null) return null;
    if (c > u) return `ปิด ${f(c)} เหนือกรอบบน ${f(u)}`;
    if (c < l) return `ปิด ${f(c)} ใต้กรอบล่าง ${f(l)}`;
    return c < m ? `ปิด ${f(c)} ต่ำกว่าเส้นกลาง ${f(m)}` : `ปิด ${f(c)} เหนือเส้นกลาง ${f(m)} แต่ยังไม่พ้นกรอบบน ${f(u)}`;
  }),
  plot: (r) => ({
    overlays: [
      { kind: "line", title: "กรอบบน", color: COLORS.up, values: r.upper },
      { kind: "line", title: "เส้นกลาง", color: COLORS.amber, values: r.mid },
      { kind: "line", title: "กรอบล่าง", color: COLORS.down, values: r.lower },
    ],
  }),
});
