import type { BacktestConfig } from "./types";

export const CALM_LABEL = "ลงเงินน้อยลงตอนแกว่งแรง";
export const BTC_LABEL = "ดู BTC ด้วย";
/** What our own tests said about the BTC filter: 20 coins, 14 styles — it is not a sure improvement */
export const BTC_CAUTION = "ไม่ได้ช่วยทุกช่วง: 5 ปีหลัง การทดสอบที่ได้กำไรเพิ่มจาก 41 เป็น 56 ใน 100 ครั้ง แต่ปี 2021 (เม.ย. ถึง ธ.ค.) กลับลดจาก 52 เหลือ 42";

/**
 * Set the money / BTC options. An option that is off is left out, always in the same order, so a setup compares
 * equal to one saved before these options existed.
 */
export function withExtras(c: BacktestConfig, patch: Pick<BacktestConfig, "sizing" | "btcFilter">): BacktestConfig {
  const { sizing, btcFilter, ...rest } = c;
  const now = { sizing, btcFilter, ...patch };
  return { ...rest, ...(now.sizing === "calm" ? { sizing: "calm" as const } : {}), ...(now.btcFilter ? { btcFilter: true } : {}) };
}

/** The settings that are not on by default, in words — money per trade and the BTC filter */
export function extrasText(c: Pick<BacktestConfig, "sizing" | "btcFilter"> | null | undefined): string[] {
  return [...(c?.btcFilter ? [BTC_LABEL] : []), ...(c?.sizing === "calm" ? [CALM_LABEL] : [])];
}
