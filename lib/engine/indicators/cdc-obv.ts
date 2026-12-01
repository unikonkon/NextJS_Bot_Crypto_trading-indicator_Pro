import { defineIndicator, type Bars, type MarkerPlot, type Params } from "../types";
import { cdcActionZone } from "@/lib/indicators";
import { emaN, crossSignals, fromBuySell, COLORS } from "../math";

const ZONE_COLORS: Record<string, string> = {
  green: "#10b981",
  red: "#ef4444",
  blue: "#3b82f6",
  lightblue: "#67e8f9",
  orange: "#f97316",
  yellow: "#eab308",
};

/** Timeframes the built-in OBV filter can run on (param `obvTf` = index) */
const OBV_TFS = [
  { label: "1D", minutes: 1440 },
  { label: "3D", minutes: 4320 },
  { label: "1W", minutes: 10080 },
];
const DAY = 86_400_000;

function obvTf(p: Params) {
  return OBV_TFS[Math.round(p.obvTf)] ?? OBV_TFS[1];
}

/** Open time of the Binance candle of `minutes` that contains t (3D counts from 2017-08-17, 1W from Monday) */
function groupStart(t: number, minutes: number): number {
  const d = Math.floor(t / DAY);
  if (minutes === 4320) return (d - ((((d - 1) % 3) + 3) % 3)) * DAY;
  if (minutes === 10080) return (d - ((((d - 4) % 7) + 7) % 7)) * DAY;
  const ms = minutes * 60_000;
  return Math.floor(t / ms) * ms;
}

/**
 * OBV Trend on the larger timeframe, built from the given bars:
 * side per bar = last OBV/EMA cross of the larger candles closed by that bar's close (no lookahead).
 * A partial first candle is skipped; a candle whose last bar is missing closes on the next one.
 */
function obvTrend(b: Bars, tfMinutes: number, innerMinutes: number, length: number) {
  const n = b.length;
  const side = new Int8Array(n);
  const line: (number | null)[] = new Array(n).fill(null);
  const signal: (number | null)[] = new Array(n).fill(null);
  const applies = tfMinutes > 0 && tfMinutes < innerMinutes;
  if (!applies) return { applies, side, line, signal };

  const barMs = tfMinutes * 60_000;
  const innerMs = innerMinutes * 60_000;
  const gClose: number[] = [];
  const gVol: number[] = [];
  const gEnd: number[] = []; // bar at whose close the candle is known
  let start = Number.NaN, vol = 0, last = 0, pending = false;
  const flush = (at: number) => { gClose.push(last); gVol.push(vol); gEnd.push(at); pending = false; };
  for (let i = 0; i < n; i++) {
    const g = groupStart(b.time[i], innerMinutes);
    if (g !== start) {
      if (pending) flush(i);
      start = g;
      vol = 0;
      pending = i > 0 || b.time[i] === g;
    }
    vol += b.volume[i];
    last = b.close[i];
    if (pending && b.time[i] + barMs >= start + innerMs) flush(i);
  }

  const m = gClose.length;
  const obvLine: number[] = new Array(m).fill(0);
  for (let j = 1; j < m; j++) obvLine[j] = obvLine[j - 1] + (gClose[j] > gClose[j - 1] ? gVol[j] : gClose[j] < gClose[j - 1] ? -gVol[j] : 0);
  const ema = emaN(obvLine, length);
  const cross = crossSignals(obvLine, ema);

  let j = -1, cur = 0;
  for (let i = 0; i < n; i++) {
    while (j + 1 < m && gEnd[j + 1] <= i) {
      j++;
      if (cross[j] !== 0) cur = cross[j];
    }
    if (j < 0) continue;
    side[i] = cur;
    line[i] = obvLine[j];
    signal[i] = ema[j];
  }
  return { applies, side, line, signal };
}

const sideTh = (s: number) => (s > 0 ? "ขาขึ้น" : s < 0 ? "ขาลง" : "ยังไม่มีทิศ");

export default defineIndicator({
  id: "cdc_obv",
  name: "CDC ActionZone V3 + กรอง OBV Trend",
  category: "trend",
  longRule: "แท่งเขียวแรกของ CDC (Fast EMA > Slow EMA และราคาอยู่เหนือ Fast) ตอนที่ OBV Trend บน TF ใหญ่ (ค่าเริ่มต้น 3D) เป็นขาขึ้น",
  shortRule: "แท่งแดงแรกของ CDC (Fast EMA < Slow EMA และราคาอยู่ใต้ Fast) ตอนที่ OBV Trend บน TF ใหญ่เป็นขาลง",
  description:
    "CDC ActionZone V3 แบบ Long + Short ที่มี OBV Trend บน timeframe ใหญ่เป็นตัวกรองในตัว: สัญญาณฝั่งตรงข้ามปิดไม้ทุกครั้ง " +
    "แต่จะเปิดฝั่งใหม่เฉพาะเมื่อ OBV ไปทางเดียวกัน ไม่งั้นรอว่างจนกว่า CDC ให้สัญญาณใหม่ · " +
    "ใช้เป็นตัวกรองเทรนด์ใหญ่ได้ (แนะนำ 1D): ทิศของตัวกรอง = ฝั่งที่ชุดนี้ถืออยู่ ว่าง = ไม่เปิดไม้ใหม่ · " +
    "แท่ง OBV ประกอบจากแท่งที่ได้รับตามรอบเวลาของ Binance และใช้เฉพาะแท่งที่ปิดแล้ว (ถ้า TF ที่รันใหญ่เท่าหรือเกิน TF ของ OBV จะไม่กรอง)",
  minBars: 27,
  params: [
    { key: "fastPeriod", label: "Fast EMA", hint: "ค่ามาตรฐาน 12", default: 12, min: 2, max: 100, step: 1 },
    { key: "slowPeriod", label: "Slow EMA", hint: "ค่ามาตรฐาน 26", default: 26, min: 3, max: 300, step: 1 },
    { key: "obvTf", label: "Timeframe ของ OBV", hint: "ตัวกรองในตัว — ต้องใหญ่กว่า timeframe ที่รัน", default: 1, min: 0, max: OBV_TFS.length - 1, step: 1, options: OBV_TFS.map((t) => t.label) },
    { key: "obvLength", label: "OBV Signal EMA", default: 20, min: 2, max: 200, step: 1 },
  ],
  // CDC's own warm-up, and enough bars for the larger OBV candles to form their EMA
  warmupBars: (p, tf) => {
    const inner = obvTf(p).minutes;
    const obvBars = tf > 0 && tf < inner ? Math.ceil(inner / tf) * (p.obvLength + 5) : 0;
    return Math.max(27, p.slowPeriod + 1, obvBars);
  },
  maxTfMinutes: (p) => obvTf(p).minutes - 1,
  engine: () => ({ kind: "exposure", direction: "both", fill: "close" }),
  compute: (b, p, ctx) => {
    const n = b.length;
    const tf = obvTf(p);
    const cdc = cdcActionZone(b.close, p.fastPeriod, p.slowPeriod, 1);
    const sig = fromBuySell(cdc.signal);
    const obv = obvTrend(b, ctx.tfMinutes, tf.minutes, p.obvLength);
    const exposure: number[] = new Array(n).fill(0);
    const reason: (string | null)[] = new Array(n).fill(null);
    const blocked: number[] = [];
    // Same as trading CDC with the OBV filter: close on the opposite signal, open only on the OBV side
    let pos = 0;
    for (let i = Math.max(0, ctx.startIndex); i < n; i++) {
      const s = sig[i];
      if (s !== 0 && s !== pos) {
        if (pos !== 0) pos = 0;
        if (!obv.applies || obv.side[i] === s) pos = s;
        else {
          blocked.push(i);
          reason[i] = `CDC ${s > 0 ? "ซื้อ" : "ขาย"} แต่ OBV ${tf.label} ${sideTh(obv.side[i])} — ไม่เปิดไม้`;
        }
      }
      exposure[i] = pos;
    }
    return { cdc, obv, exposure, reason, blocked, tfLabel: tf.label };
  },
  signals: (r) => new Int8Array(r.exposure.length),
  exposure: (r) => ({ exposure: r.exposure }),
  reasons: (r) => r.reason,
  plot: (r) => {
    const markers: MarkerPlot[] = r.blocked.map((i) => ({
      index: i,
      position: r.cdc.signal[i] === "BUY" ? "belowBar" : "aboveBar",
      color: COLORS.grey,
      shape: "circle",
      text: `OBV ${r.tfLabel} ไม่ให้`,
    }));
    return {
      overlays: [
        { kind: "line", title: "Fast EMA", color: COLORS.blue, values: r.cdc.fastMA },
        { kind: "line", title: "Slow EMA", color: COLORS.amber, values: r.cdc.slowMA },
      ],
      panes: r.obv.applies
        ? [{
            title: `OBV ${r.tfLabel}`,
            series: [
              { kind: "line", title: `OBV ${r.tfLabel}`, color: COLORS.cyan, values: r.obv.line },
              { kind: "line", title: "EMA", color: COLORS.orange, values: r.obv.signal },
            ],
          }]
        : [],
      markers,
      barColors: r.cdc.zone.map((z) => (z ? ZONE_COLORS[z] ?? null : null)),
    };
  },
});
