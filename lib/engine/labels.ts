import type { BacktestConfig } from "./types";

export const CALM_LABEL = "ลงเงินน้อยลงตอนแกว่งแรง";
export const BTC_LABEL = "ดู BTC ด้วย";
/** What our own tests said about the BTC filter: 20 coins, 14 styles — it is not a sure improvement */
export const BTC_CAUTION = "ไม่ได้ช่วยทุกช่วง: 5 ปีหลัง การทดสอบที่ได้กำไรเพิ่มจาก 41 เป็น 56 ใน 100 ครั้ง แต่ปี 2021 (เม.ย. ถึง ธ.ค.) กลับลดจาก 52 เหลือ 42";

/** Our own tests (20 coins, 5 years): settings that sound like an improvement and mostly are not, said before they are pressed */
export const STOP_CAUTION = "มักไม่ช่วยให้กำไรดีขึ้น: ซื้ออย่างเดียวแล้วตั้ง 2 เท่า เงินน้อยลง 10 จาก 12 สไตล์ ตั้ง 4 เท่า 11 จาก 12 เพราะทุกสไตล์มีจุดขายอยู่แล้ว ส่วนชอร์ตผลก้ำกึ่ง แต่ควรมีไว้ เพราะเสียได้หมดก้อน";
export const TUNE_CAUTION = "ค่าที่จูนมาดีที่สุด พอใช้กับปีถัดไป ชนะค่าเดิมแค่ 49 ใน 100 ครั้ง เท่ากับโยนเหรียญ (เราลอง 1,307 ครั้ง)";
export const CALM_NOTE = "ช่วงที่ขาดทุนหนักสุดเล็กลงครบทั้ง 14 สไตล์ ค่ากลางจาก −29% เหลือ −12% ส่วนกำไรน้อยลง 5 สไตล์ (แบ่งเงิน 20 เหรียญ 5 ปี แท่ง 4 ชม.)";

type Extras = Pick<BacktestConfig, "sizing" | "btcFilter" | "longHoldPct">;

/**
 * Set the money / BTC / holding cost options. An option that is off is left out, always in the same order, so a setup
 * compares equal to one saved before these options existed.
 */
export function withExtras(c: BacktestConfig, patch: Extras): BacktestConfig {
  const { sizing, btcFilter, longHoldPct, ...rest } = c;
  const now = { sizing, btcFilter, longHoldPct, ...patch };
  return {
    ...rest,
    ...(now.sizing === "calm" ? { sizing: "calm" as const } : {}),
    ...(now.btcFilter ? { btcFilter: true } : {}),
    ...(now.longHoldPct && now.longHoldPct > 0 ? { longHoldPct: now.longHoldPct } : {}),
  };
}

/** The settings that are not on by default, in words — money per trade and the BTC filter */
export function extrasText(c: Pick<BacktestConfig, "sizing" | "btcFilter"> | null | undefined): string[] {
  return [...(c?.btcFilter ? [BTC_LABEL] : []), ...(c?.sizing === "calm" ? [CALM_LABEL] : [])];
}

/** What a crypto result has taken off, in words: "ค่าธรรมเนียม 0.1% + ราคาเลื่อน 0.05% ต่อข้าง" */
export function costText(c: Pick<BacktestConfig, "feesPct" | "slippagePct" | "longHoldPct">): string {
  const side = [c.feesPct > 0 ? `ค่าธรรมเนียม ${c.feesPct}%` : "", c.slippagePct > 0 ? `ราคาเลื่อน ${c.slippagePct}%` : ""].filter(Boolean);
  const parts = [side.length ? `${side.join(" + ")} ต่อข้าง` : "", c.longHoldPct ? `ค่าถือ Long ${c.longHoldPct}% ต่อวัน` : ""].filter(Boolean);
  return parts.join(" + ") || "ยังไม่ได้หักต้นทุน";
}
