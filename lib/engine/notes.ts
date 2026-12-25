import type { BacktestResult, IndicatorDef, Trade } from "./types";

const price = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: v >= 1000 ? 2 : v >= 1 ? 4 : 8 });

function entryText(def: IndicatorDef, t: Trade): string {
  const rule = t.side === "long" ? def.longRule : def.shortRule;
  return rule ?? `${def.name} ให้สัญญาณ${t.side === "long" ? "ซื้อ" : "ขาย"}`;
}

function exitText(def: IndicatorDef, t: Trade): string {
  const at = price(t.exitPrice);
  switch (t.exitReason) {
    case "stopLoss": return `ราคาแตะจุดตัดขาดทุนที่ ${at}`;
    case "takeProfit": return `ราคาถึงเป้ากำไรที่ ${at}`;
    case "trailing": return `ราคาแตะจุดขายที่เลื่อนตามราคาที่ ${at}`;
    case "liquidation": return `ขาดทุนเท่ากับเงินทั้งบัญชีที่ราคา ${at} หลังจากนี้ไม่มีเงินเปิดไม้ใหม่`;
    case "end": return `ยังถืออยู่ตอนข้อมูลจบ คิดกำไรที่ราคา ${at}`;
    case "signal": {
      const long = t.side === "long";
      return (long ? def.longExitRule ?? def.shortRule : def.shortExitRule ?? def.longRule)
        ?? `${def.name} ให้สัญญาณ${long ? "ขาย" : "ซื้อกลับ"}`;
    }
  }
}

/** Every trade says why it was opened and closed: the strategy's own words, else its rule or the level that was touched */
export function fillNotes(r: BacktestResult, def: IndicatorDef): BacktestResult {
  for (const t of r.trades) {
    t.entryNote ??= entryText(def, t);
    t.exitNote ??= exitText(def, t);
  }
  return r;
}
