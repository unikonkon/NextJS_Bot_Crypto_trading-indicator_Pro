/**
 * The styles of the picture shelf: 14 of the app's indicators in plain words, each with a drawing and one dial
 * of five steps, from "enters often" to "enters rarely" (the middle one is the indicator's own default).
 */
import { DIRECTION_PARAM } from "@/lib/engine/indicators/position-machine";
import type { BacktestConfig, IndicatorDef, Params, TradeMode } from "@/lib/engine/types";

export type StyleGroup = "break" | "trend" | "back";
export const STYLE_GROUPS: { id: StyleGroup; label: string; hint: string }[] = [
  { id: "break", label: "ทะลุแล้วตาม", hint: "รอราคาทะลุยอดเดิมหรือกรอบ แล้วซื้อตาม" },
  { id: "trend", label: "ตามเทรนด์", hint: "ขึ้นก็ถือ ลงก็ออก" },
  { id: "back", label: "สวนทาง", hint: "ซื้อตอนลงมาก ขายตอนขึ้นมาก" },
];

/**
 * One stroke or fill of a 64×36 drawing: p price · a average line · g/r green/red line · d dashed level · s thin ·
 * G/R/A/S filled areas (green, red, band, grey) · dot = where it enters ("x y")
 */
export type IconMark = "p" | "a" | "g" | "r" | "d" | "s" | "G" | "R" | "A" | "S" | "dot";

export interface TradeStyle {
  /** Indicator id */
  id: string;
  group: StyleGroup;
  name: string;
  /** What traders call it */
  tag: string;
  /** What the dial changes, its five settings, and the real numbers behind each */
  knob: string;
  dial: Params[];
  words: string[];
  /** What turning it towards "often" / "rarely" does */
  low: string;
  high: string;
  enter: string;
  leave: string;
  good: string;
  bad: string;
  icon: [IconMark, string][];
}

export const STYLES: TradeStyle[] = [
  {
    id: "keltner_breakout", group: "break", name: "ทะลุกรอบบนแล้วตาม", tag: "Keltner breakout", knob: "ความกว้างของกรอบ",
    dial: [{ multiplier: 1 }, { multiplier: 1.5 }, { multiplier: 2 }, { multiplier: 2.5 }, { multiplier: 3 }],
    words: ["1 เท่าของระยะแกว่ง", "1.5 เท่าของระยะแกว่ง", "2 เท่าของระยะแกว่ง", "2.5 เท่าของระยะแกว่ง", "3 เท่าของระยะแกว่ง"],
    low: "กรอบแคบ ขยับแรงนิดเดียวก็ซื้อ", high: "กรอบกว้าง ซื้อเฉพาะตอนพุ่งแรงจริง",
    enter: "ราคาปิดเหนือขอบบนของกรอบ (กรอบล้อมค่าเฉลี่ย 20 แท่ง)", leave: "ราคาปิดกลับลงมาใต้ค่าเฉลี่ย",
    good: "ราคาเริ่มเร่งแรงผิดปกติ และออกเร็วเมื่อแรงหมด", bad: "ช่วงแกว่งแรงแต่ไม่ไปไหน",
    icon: [["A", "M2 18C22 20 42 16 62 8V22C42 30 22 34 2 32z"], ["a", "M2 25C22 27 42 23 62 15"], ["p", "M2 27 10 22 18 29 26 24 32 25 40 11 48 6 54 9 62 2"], ["dot", "38 15"]],
  },
  {
    id: "high50_trail", group: "trend", name: "ยอดใหม่ 50 วัน แล้วเลื่อนจุดขายตามราคา", tag: "Donchian 50 + 3 ATR", knob: "ปล่อยให้ร่วงจากยอดแค่ไหนถึงขาย",
    dial: [{ multiplier: 2 }, { multiplier: 2.5 }, { multiplier: 3 }, { multiplier: 4 }, { multiplier: 5 }],
    words: ["2 เท่าของระยะแกว่ง", "2.5 เท่าของระยะแกว่ง", "3 เท่าของระยะแกว่ง", "4 เท่าของระยะแกว่ง", "5 เท่าของระยะแกว่ง"],
    low: "จุดขายชิดราคา ออกไว เก็บกำไรสั้น โดนสะบัดออกบ่อย", high: "จุดขายห่างราคา ถือได้ยาว แต่คืนกำไรมากขึ้นก่อนขาย",
    enter: "ราคาปิดสูงสุดในรอบ 50 แท่ง ขณะเส้นเฉลี่ย 50 อยู่เหนือเส้น 100", leave: "ราคาร่วงจากยอดที่ทำไว้เกินระยะที่ตั้ง (จุดขายเลื่อนขึ้นตามราคา)",
    good: "เทรนด์ใหญ่ที่ไปยาว กฎเดิมคิดมาสำหรับแท่งวัน (1d)", bad: "ราคาแกว่งในกรอบ ซื้อที่ยอดแล้วย่อกลับ",
    icon: [["d", "M2 15H36"], ["p", "M2 26 9 17 16 24 24 17 31 21 38 11 45 13 52 4 58 8 62 13"], ["r", "M38 25H45V20H52V13H62"]],
  },
  {
    id: "turtle_skip", group: "break", name: "แบบเต่า ข้ามรอบหลังชนะ", tag: "Turtle 20/10", knob: "มองยอดเดิมย้อนหลังกี่แท่ง",
    dial: [{ entry: 10, exit: 5, failsafe: 30 }, { entry: 15, exit: 8, failsafe: 40 }, { entry: 20, exit: 10, failsafe: 55 }, { entry: 30, exit: 15, failsafe: 80 }, { entry: 55, exit: 20, failsafe: 110 }],
    words: ["ซื้อ 10 / ขาย 5 แท่ง", "ซื้อ 15 / ขาย 8 แท่ง", "ซื้อ 20 / ขาย 10 แท่ง", "ซื้อ 30 / ขาย 15 แท่ง", "ซื้อ 55 / ขาย 20 แท่ง"],
    low: "ยอดใกล้ๆ เข้าบ่อย ถือสั้น ทะลุหลอกบ่อย", high: "ยอดเก่าไกลๆ เข้าน้อย ถือยาว แต่เข้าออกช้า",
    enter: "ราคาทะลุยอดเดิม (ถ้ารอบก่อนเพิ่งกำไร ข้ามรอบนี้)", leave: "ราคาหลุดก้นเดิม หรือถึงจุดตัดขาดทุนของสไตล์เอง",
    good: "จับรอบใหญ่ ตัดขาดทุนให้เองทุกไม้", bad: "ออกข้าง ทะลุหลอกหลายรอบติดกัน",
    icon: [["d", "M2 12H30M34 24H62"], ["p", "M2 24 9 14 16 21 23 14 30 10 38 4 46 9 52 18 58 26 62 30"], ["dot", "28 12"]],
  },
  {
    id: "supertrend", group: "trend", name: "เส้นตามราคา", tag: "Supertrend", knob: "ระยะห่างของเส้นจากราคา",
    dial: [{ atrPeriod: 10, multiplier: 1.5 }, { atrPeriod: 10, multiplier: 2 }, { atrPeriod: 10, multiplier: 3 }, { atrPeriod: 10, multiplier: 4 }, { atrPeriod: 10, multiplier: 5 }],
    words: ["1.5 เท่าของระยะแกว่ง", "2 เท่าของระยะแกว่ง", "3 เท่าของระยะแกว่ง", "4 เท่าของระยะแกว่ง", "5 เท่าของระยะแกว่ง"],
    low: "เส้นชิดราคา เข้าไว ถือสั้น โดนหลอกบ่อย", high: "เส้นห่างราคา ถือยาว แต่เข้าออกช้า ไม้แพ้เสียก้อนใหญ่ขึ้น",
    enter: "ราคาปิดทะลุขึ้นเหนือเส้น", leave: "ราคาปิดหลุดลงใต้เส้น",
    good: "ราคาวิ่งทางเดียวยาวๆ", bad: "ราคาแกว่งในกรอบ จะซื้อแพงขายถูกติดกันหลายไม้",
    icon: [["p", "M2 25 10 17 16 21 26 9 32 14 42 4 50 13 56 22 62 27"], ["g", "M2 33H12V28H20V24H30V19H38V14H50"], ["r", "M50 5H56V11H62"]],
  },
  {
    id: "ema_cross", group: "trend", name: "เส้นสั้นตัดเส้นยาว", tag: "EMA Cross", knob: "ความยาวของเส้นค่าเฉลี่ยสองเส้น",
    dial: [{ fast: 5, slow: 13 }, { fast: 7, slow: 17 }, { fast: 9, slow: 21 }, { fast: 20, slow: 50 }, { fast: 50, slow: 200 }],
    words: ["5 / 13 แท่ง", "7 / 17 แท่ง", "9 / 21 แท่ง", "20 / 50 แท่ง", "50 / 200 แท่ง"],
    low: "ดูเทรนด์เล็ก เส้นตัดกันบ่อย โดนหลอกบ่อย", high: "ดูเทรนด์ใหญ่ ถือยาว แต่เข้าออกช้า",
    enter: "เส้นค่าเฉลี่ยสั้นตัดขึ้นเหนือเส้นยาว", leave: "เส้นสั้นตัดลงใต้เส้นยาว",
    good: "เทรนด์ยาวหลายสัปดาห์", bad: "ตลาดออกข้าง เส้นจะตัดกันไปมาไม่หยุด",
    icon: [["a", "M2 19C20 25 38 24 62 13"], ["g", "M2 29C14 34 24 28 32 21S50 5 62 4"], ["dot", "31 22"]],
  },
  {
    id: "cdc_actionzone", group: "trend", name: "ไฟเขียวไฟแดง", tag: "CDC ActionZone", knob: "ความยาวของเส้นค่าเฉลี่ยสองเส้น",
    dial: [{ fastPeriod: 6, slowPeriod: 13 }, { fastPeriod: 9, slowPeriod: 20 }, { fastPeriod: 12, slowPeriod: 26 }, { fastPeriod: 24, slowPeriod: 52 }, { fastPeriod: 48, slowPeriod: 104 }],
    words: ["6 / 13 แท่ง", "9 / 20 แท่ง", "12 / 26 แท่ง", "24 / 52 แท่ง", "48 / 104 แท่ง"],
    low: "ไฟเปลี่ยนสีบ่อย โดนหลอกบ่อย", high: "เปลี่ยนสีน้อยครั้ง ถือยาว แต่เข้าออกช้า",
    enter: "เส้นสั้นอยู่เหนือเส้นยาว และราคาปิดเหนือเส้นสั้น (ไฟเขียว)", leave: "กลับข้างทั้งสองอย่าง (ไฟแดง)",
    good: "เทรนด์ยาว คนที่อยากได้สีบอกชัดๆ (ถ้าตั้งความยาวเส้นเท่ากัน ผลเหมือน “เส้นสั้นตัดเส้นยาว” ทุกไม้)", bad: "ตลาดออกข้าง ไฟจะสลับสีบ่อย",
    icon: [["R", "M3 8h5v14H3zM11 12h5v14h-5zM19 17h5v12h-5z"], ["G", "M27 18h5v13h-5zM35 13h5v13h-5zM43 8h5v14h-5zM51 3h5v14h-5z"]],
  },
  {
    id: "cm_macd", group: "trend", name: "แรงส่งกลับทิศ", tag: "MACD", knob: "ความยาวของสามเส้น",
    dial: [{ fastLength: 6, slowLength: 13, signalLength: 5 }, { fastLength: 8, slowLength: 17, signalLength: 9 }, { fastLength: 12, slowLength: 26, signalLength: 9 }, { fastLength: 24, slowLength: 52, signalLength: 18 }, { fastLength: 36, slowLength: 78, signalLength: 27 }],
    words: ["6 / 13 / 5", "8 / 17 / 9", "12 / 26 / 9", "24 / 52 / 18", "36 / 78 / 27"],
    low: "จับแรงส่งสั้นๆ สัญญาณถี่ เสียค่าธรรมเนียมเยอะ", high: "จับเฉพาะรอบใหญ่ สัญญาณน้อยลง แต่ช้ากว่า",
    enter: "เส้น MACD ตัดขึ้นเหนือเส้นสัญญาณ", leave: "เส้น MACD ตัดลง",
    good: "ช่วงที่ราคาเร่งตัวชัดเจน", bad: "สัญญาณถี่มาก ค่าธรรมเนียมกินกำไรถ้าใช้แท่งเล็ก",
    icon: [["d", "M2 18H62"], ["R", "M4 18h5v6H4zM12 18h5v12h-5zM20 18h5v7h-5z"], ["G", "M28 13h5v5h-5zM36 7h5v11h-5zM44 3h5v15h-5zM52 9h5v9h-5z"]],
  },
  {
    id: "obv_trend", group: "trend", name: "เงินไหลเข้าไหลออก", tag: "OBV", knob: "จำนวนแท่งของเส้นเฉลี่ย",
    dial: [{ length: 10 }, { length: 15 }, { length: 20 }, { length: 50 }, { length: 100 }],
    words: ["10 แท่ง", "15 แท่ง", "20 แท่ง", "50 แท่ง", "100 แท่ง"],
    low: "เส้นเฉลี่ยไว ตัดกันถี่มาก", high: "เส้นเฉลี่ยนิ่ง ตัดกันน้อยลง แต่ช้ากว่า",
    enter: "ปริมาณซื้อสะสมตัดขึ้นเหนือค่าเฉลี่ยของตัวเอง", leave: "ปริมาณสะสมตัดลง",
    good: "ใช้ยืนยันว่ามีแรงซื้อจริง", bad: "สัญญาณถี่ที่สุดในกลุ่มนี้ ค่าธรรมเนียมกินกำไรหมดถ้าไม่กรองเทรนด์",
    icon: [["A", "M2 30 12 26 20 28 30 18 40 20 50 9 62 6V35H2z"], ["g", "M2 30 12 26 20 28 30 18 40 20 50 9 62 6"], ["a", "M2 27C20 30 38 22 62 14"]],
  },
  {
    id: "donchian_breakout", group: "break", name: "ทะลุยอดเดิม", tag: "Donchian", knob: "มองยอดย้อนหลังกี่แท่ง",
    dial: [{ length: 10 }, { length: 15 }, { length: 20 }, { length: 40 }, { length: 55 }],
    words: ["10 แท่ง", "15 แท่ง", "20 แท่ง", "40 แท่ง", "55 แท่ง"],
    low: "ยอดใกล้ๆ ทะลุง่าย ทะลุหลอกบ่อย", high: "ยอดเก่าไกลๆ ทะลุยาก แต่กว่าจะเข้าราคาก็ไปไกลแล้ว",
    enter: "ราคาปิดสูงกว่ายอดเดิม", leave: "ราคาปิดต่ำกว่าก้นเดิม",
    good: "จับรอบขึ้นใหญ่ได้ตั้งแต่ต้น", bad: "ทะลุหลอก ขึ้นไปแล้วร่วงกลับ",
    icon: [["d", "M2 13H40M2 31H40"], ["p", "M2 24 8 15 14 28 20 17 26 27 32 16 38 20 46 8 52 11 62 2"], ["dot", "43 12"]],
  },
  {
    id: "volume_v2", group: "break", name: "ทะลุพร้อมคนแห่ซื้อ", tag: "Volume breakout", knob: "มองยอดย้อนหลังกี่แท่ง",
    dial: [{ volumeBreakoutLength: 10 }, { volumeBreakoutLength: 15 }, { volumeBreakoutLength: 20 }, { volumeBreakoutLength: 40 }, { volumeBreakoutLength: 55 }],
    words: ["10 แท่ง", "15 แท่ง", "20 แท่ง", "40 แท่ง", "55 แท่ง"],
    low: "ยอดใกล้ๆ ทะลุง่าย เข้าบ่อย", high: "ยอดเก่าไกลๆ ทะลุยาก เข้าน้อย",
    enter: "แท่งเขียวปิดใกล้ยอดแท่งและสูงกว่ายอดเดิม พร้อมปริมาณซื้อขายเกิน 1.8 เท่าของปกติ", leave: "ปิดต่ำกว่าจุดต่ำเดิม หรือมีแท่งขายแรงพร้อมปริมาณ",
    good: "มีข่าวหรือเงินก้อนใหญ่เข้า", bad: "พลาดขาขึ้นที่ค่อยๆ ไปแบบเงียบๆ",
    icon: [["d", "M2 11H38"], ["p", "M2 18 10 12 18 19 26 13 32 17 40 6 50 8 62 2"], ["S", "M4 30h5v5H4zM12 28h5v7h-5zM20 31h5v4h-5zM28 29h5v6h-5z"], ["G", "M36 19h6v16h-6zM45 25h5v10h-5zM53 27h5v8h-5z"]],
  },
  {
    id: "squeeze_v2", group: "break", name: "บีบแคบแล้วพุ่ง", tag: "Squeeze", knob: "จำนวนแท่งที่ใช้วัดการบีบ",
    dial: [{ squeezeBbLength: 10, squeezeKcLength: 10 }, { squeezeBbLength: 15, squeezeKcLength: 15 }, { squeezeBbLength: 20, squeezeKcLength: 20 }, { squeezeBbLength: 30, squeezeKcLength: 30 }, { squeezeBbLength: 50, squeezeKcLength: 50 }],
    words: ["10 แท่ง", "15 แท่ง", "20 แท่ง", "30 แท่ง", "50 แท่ง"],
    low: "วัดช่วงสั้น เจอการบีบบ่อย", high: "วัดช่วงยาว รอการบีบรอบใหญ่",
    enter: "ราคาแกว่งแคบผิดปกติ แล้วเริ่มขยายตัวทางขึ้น", leave: "แรงส่งพลิกจากบวกเป็นลบ",
    good: "หลังราคานิ่งมานาน", bad: "พุ่งหลอกแล้วกลับเข้ากรอบ",
    icon: [["A", "M2 4C14 8 22 14 34 15 44 15 52 6 62 2V34C52 30 44 22 34 21 22 22 14 28 2 32z"], ["p", "M2 10 8 26 14 13 20 22 26 16 32 19 38 17 46 11 54 7 62 3"]],
  },
  {
    id: "smc", group: "break", name: "โครงสร้างราคา", tag: "SMC", knob: "ยอดหรือก้นต้องเด่นกว่าข้างๆ กี่แท่ง",
    dial: [{ internalSize: 3, swingSize: 30 }, { internalSize: 4, swingSize: 40 }, { internalSize: 5, swingSize: 50 }, { internalSize: 8, swingSize: 80 }, { internalSize: 12, swingSize: 120 }],
    words: ["3 แท่ง", "4 แท่ง", "5 แท่ง", "8 แท่ง", "12 แท่ง"],
    low: "นับยอดกับก้นเล็กๆ สัญญาณเยอะ", high: "นับเฉพาะยอดกับก้นใหญ่ สัญญาณน้อย",
    enter: "ราคาปิดทะลุยอดย่อยล่าสุด (ถ้าราคาอยู่โซนบนของรอบแล้วไม่ซื้อ เว้นแต่เพิ่งกลับจากขาลง)", leave: "ราคาปิดหลุดก้นย่อยล่าสุด",
    good: "จุดเปลี่ยนจากขาลงเป็นขาขึ้น", bad: "ออกข้างแคบๆ ยอดกับก้นถี่เกินไป",
    icon: [["p", "M2 6 12 20 20 13 30 31 38 22 44 25 54 6 62 9"], ["d", "M20 13H52"], ["dot", "50 13"]],
  },
  {
    id: "rsi", group: "back", name: "ลงมากแล้วซื้อ", tag: "RSI 30 / 70", knob: "ระดับที่ถือว่าลงมากหรือขึ้นมากไป",
    dial: [{ buyThreshold: 40, sellThreshold: 60 }, { buyThreshold: 35, sellThreshold: 65 }, { buyThreshold: 30, sellThreshold: 70 }, { buyThreshold: 25, sellThreshold: 75 }, { buyThreshold: 20, sellThreshold: 80 }],
    words: ["40 / 60", "35 / 65", "30 / 70", "25 / 75", "20 / 80"],
    low: "ลงไม่มากก็ซื้อ ขึ้นไม่มากก็ขาย", high: "รอลงหนักถึงซื้อ รอขึ้นหนักถึงขาย ถือนานมาก",
    enter: "RSI ต่ำกว่าเส้นล่าง (ลงมากไป)", leave: "RSI สูงกว่าเส้นบน (ขึ้นมากไป)",
    good: "ราคาแกว่งในกรอบกว้างๆ", bad: "ขาลงยาว ซื้อแล้วราคายังลงต่อ ต้องถือขาดทุนไปเรื่อยๆ",
    icon: [["d", "M2 8H62M2 28H62"], ["p", "M2 16 10 20 18 31 26 24 34 14 44 5 52 11 62 18"], ["dot", "18 31"]],
  },
  {
    id: "bollinger_reversion", group: "back", name: "เด้งจากขอบกรอบ", tag: "Bollinger", knob: "ความกว้างของกรอบ",
    dial: [{ mult: 1 }, { mult: 1.5 }, { mult: 2 }, { mult: 2.5 }, { mult: 3 }],
    words: ["1 เท่าของการแกว่งปกติ", "1.5 เท่าของการแกว่งปกติ", "2 เท่าของการแกว่งปกติ", "2.5 เท่าของการแกว่งปกติ", "3 เท่าของการแกว่งปกติ"],
    low: "กรอบแคบ แตะขอบบ่อย", high: "กรอบกว้าง รอราคาหลุดไกลๆ",
    enter: "ราคาหลุดขอบล่าง แล้วปิดกลับเข้ามาในกรอบ", leave: "ราคาทะลุขอบบน แล้วปิดกลับลงมา",
    good: "ราคาแกว่งขึ้นลงเป็นจังหวะ", bad: "เทรนด์แรง ราคาจะเกาะขอบไปเรื่อยๆ ไม่เด้ง",
    icon: [["A", "M2 6C22 9 42 5 62 7V29C42 31 22 27 2 30z"], ["p", "M2 16 12 24 20 33 28 23 38 13 48 9 62 14"], ["dot", "24 28"]],
  },
];

const BY_ID = new Map(STYLES.map((s) => [s.id, s]));
export const styleOf = (indicatorId: string): TradeStyle | null => BY_ID.get(indicatorId) ?? null;

/** Dial step the settings are on (null = set by hand to something in between) */
export function dialStep(style: TradeStyle, params: Params): number | null {
  const i = style.dial.findIndex((d) => Object.entries(d).every(([k, v]) => params[k] === v));
  return i < 0 ? null : i;
}

/** Styles that manage their own position keep the trade direction in a parameter, not in the trade settings */
export const hasDirection = (def: IndicatorDef) => def.params.some((p) => p.key === DIRECTION_PARAM.key);
const DIRECTION_OF: Record<TradeMode, number> = { long: 0, short: 1, both: 2 };

/** The same setup trading `mode` — in the trade settings and, for a style that has one, in its direction parameter */
export function withMode(def: IndicatorDef, params: Params, config: BacktestConfig, mode: TradeMode): { params: Params; config: BacktestConfig } {
  return {
    params: hasDirection(def) ? { ...params, [DIRECTION_PARAM.key]: DIRECTION_OF[mode] } : params,
    config: { ...config, mode },
  };
}
