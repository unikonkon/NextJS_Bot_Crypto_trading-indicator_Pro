/** "Answer three questions": picks up to three setups from results worked out ahead (guide-data), and turns one into a chart setup */
import { withExtras } from "@/lib/engine/labels";
import { getIndicator, normalizeParams } from "@/lib/engine/registry";
import { REAL_LONG_HOLD, type BacktestConfig, type Params } from "@/lib/engine/types";
import { INTERVAL_MINUTES } from "@/lib/types/kline";
import { CRYPTO_CONFIG } from "./defaults";
import { filterForTimeframe } from "./filter";
import { GUIDE_ROWS, HOUR_BEST, type GuideRow } from "./guide-data";
import { withMode } from "./styles";

export interface GuideAnswers {
  /** Fall of the money that can be sat through, % */
  fall: number;
  /** How often the chart is looked at, as the candle that fits */
  look: "1d" | "4h";
  /** Futures: may sell first */
  short: boolean;
}

export interface GuidePick {
  style: string;
  tf: "1d" | "4h";
  mode: "long" | "both";
  calm: boolean;
  wins: number;
  fall: number;
  pot: number;
  potFall: number;
  perYear: number;
}

const PICKS = 3;
const toPick = ([style, tf, mode, calm, wins, fall, pot, potFall, perYear]: GuideRow): GuidePick => ({ style, tf, mode, calm: !!calm, wins, fall, pot, potFall, perYear });

/** Setups on this candle that fit the answers: profit on the most coins first, each style once */
function fitting(a: GuideAnswers, tf: "1d" | "4h"): GuidePick[] {
  const seen = new Set<string>();
  return GUIDE_ROWS.map(toPick)
    .filter((p) => p.tf === tf && p.fall <= a.fall && p.pot > 0 && (a.short || p.mode === "long"))
    .sort((x, y) => y.wins - x.wins || y.pot - x.pot)
    .filter((p) => !seen.has(p.style) && !!seen.add(p.style))
    .slice(0, PICKS);
}

/** The picks, and in words where they differ from what was asked for */
export function guidePicks(a: GuideAnswers): { picks: GuidePick[]; notes: string[] } {
  const notes: string[] = [];
  let picks = fitting(a, a.look);
  if (!picks.length && a.look === "4h") {
    picks = fitting(a, "1d");
    notes.push(`แท่ง 4 ชม. ไม่มีแบบไหนที่ปกติร่วงไม่เกิน ${a.fall}% จึงให้แท่ง 1 วันแทน`);
  }
  if (a.short && picks.length && picks.every((p) => p.mode === "long")) notes.push("ชอร์ตได้ แต่แบบที่ชอร์ตด้วยกำไรน้อยเหรียญกว่า หรือร่วงเกินที่รับได้ จึงได้แบบซื้ออย่างเดียว");
  if (a.look === "4h") notes.push(`ไม่ได้เสนอแท่ง 1 ชม. เพราะแบบที่ดีที่สุดก็กำไรแค่ ${HOUR_BEST} จาก 20 เหรียญ`);
  return { picks, notes };
}

/** The pick as settings of the chart page, with the costs its numbers were worked out with */
export function guideSetup(p: GuidePick): { params: Params; config: BacktestConfig } {
  const def = getIndicator(p.style)!;
  const htf = filterForTimeframe(CRYPTO_CONFIG.htf, null, INTERVAL_MINUTES[p.tf]).htf;
  return withMode(def, normalizeParams(def, {}), withExtras({ ...CRYPTO_CONFIG, htf }, { sizing: p.calm ? "calm" : "full", longHoldPct: p.mode === "both" ? REAL_LONG_HOLD : 0 }), p.mode);
}
