/**
 * Which registered indicators can be used on forex candles. Pure.
 *
 * Forex has no central volume, so the candles carry volume 0. Every indicator was run on a year of
 * BTCUSDT 1h candles twice — with the real volume columns and with all of them set to 0 — and the ones whose
 * signals changed are listed here (measured 2026-12-14: 13 of 50). Run the same comparison again when an
 * indicator is added.
 */
import { listIndicators } from "@/lib/engine/registry";
import type { IndicatorDef } from "@/lib/engine/types";

export const FX_NEEDS_VOLUME: ReadonlySet<string> = new Set([
  "support_resistance", "vwap_cross", "obv_trend", "cdc_obv",
  "vwap_v2", "volume_v2", "obv_v2", "volume_profile_v2",
  "orderflow_v3", "orderflow_v3_zero", "orderflow_v3_long", "orderflow_v3_short", "flowgate_utbot_v3",
]);

export const fxUsable = (id: string) => !FX_NEEDS_VOLUME.has(id);

export function fxIndicators(): IndicatorDef[] {
  return listIndicators().filter((d) => fxUsable(d.id));
}
