/** Helpers shared by the pages under /saved: labels of a saved result, its best-of groups, how to view it again. */
import { INTERVAL_MINUTES } from "@/lib/types/kline";
import { getIndicator, normalizeParams } from "@/lib/engine/registry";
import { HTF_LABELS, type IndicatorDef, type Params, type StopRule, type TradeMode } from "@/lib/engine/types";
import { fxPair } from "@/lib/forex/pairs";
import type { SavedData, SavedStrategy } from "@/lib/saved/strategies";
import type { BacktestSetup } from "@/app/klines/lib/backtest-load";
import { fmtDate, fmtDays } from "@/app/klines/lib/format";

export const DIRECTION: Record<TradeMode, string> = { long: "Long อย่างเดียว", short: "Short อย่างเดียว", both: "Long + Short" };

export function dataLabel(d: SavedData): string {
  if (d.kind === "latest") return `${d.limit.toLocaleString()} แท่งล่าสุด`;
  if (d.kind === "csv") return `ไฟล์ ${d.file.replace(/\.csv$/, "")}`;
  return d.toNow ? `ย้อนหลัง ${fmtDays(d.end - d.start)}` : `${fmtDate(d.start, true).split(",")[0]} → ${fmtDate(d.end, true).split(",")[0]}`;
}

export const stopLabel = (r: StopRule) => (r.kind === "none" ? "ปิด" : r.kind === "pct" ? `${r.value}%` : `${r.value} × ATR(14)`);

/** The saved params as the strategy tab shows them (hidden ones left out) */
export function paramRows(def: IndicatorDef, saved: Params) {
  const p = normalizeParams(def, saved);
  return def.params
    .filter((pd) => !pd.visibleWhen || (p[pd.visibleWhen.key] ?? 0) === pd.visibleWhen.value)
    .map((pd) => {
      const v = p[pd.key];
      return {
        key: pd.key,
        label: pd.label,
        value: pd.toggle ? (v >= 0.5 ? "เปิด" : "ปิด") : pd.options ? pd.options[Math.round(v)] ?? String(v) : String(v),
        changed: v !== pd.default,
      };
    });
}

export const indicatorName = (item: SavedStrategy) => getIndicator(item.indicatorId)?.name ?? item.indicatorName;
/** A result of the Forex pages: its symbol is a pair id, its candles are forex ones, it opens on /forex */
export const isForex = (item: Pick<SavedStrategy, "market">) => item.market === "forex";
/** "BTC" / "EUR/USD" */
export const coinOf = (item: Pick<SavedStrategy, "symbol" | "market">) =>
  (isForex(item) ? fxPair(item.symbol)?.symbol ?? item.symbol : item.symbol.replace(/USDT$/, ""));

/** "CCI Reversal 3D" — the trend filter the result ran with (null = none) */
export function filterOf(item: SavedStrategy): string | null {
  const h = item.result.htf;
  const parts = [...(h ? [`${getIndicator(h.indicator)?.name ?? h.indicator} ${HTF_LABELS[h.interval]}`] : []), ...(item.config.btcFilter ? ["BTC"] : [])];
  return parts.length ? parts.join(" + ") : null;
}

/** Settings that differ from the indicator's defaults, e.g. "RSI Period 21 · Oversold 25" ("" = all default) */
export function tunedText(item: SavedStrategy): string {
  const def = getIndicator(item.indicatorId);
  return def ? paramRows(def, item.params).filter((p) => p.changed).map((p) => `${p.label} ${p.value}`).join(" · ") : "";
}

export interface IndicatorGroup {
  id: string;
  name: string;
  /** Best first */
  items: SavedStrategy[];
  best: SavedStrategy;
}

/** Saved results by indicator, each group sorted by return — the group with the best result first */
export function byIndicator(list: SavedStrategy[]): IndicatorGroup[] {
  const map = new Map<string, SavedStrategy[]>();
  for (const s of list) map.set(s.indicatorId, [...(map.get(s.indicatorId) ?? []), s]);
  return [...map]
    .map(([id, items]) => {
      const sorted = [...items].sort((a, b) => b.result.totalReturnPct - a.result.totalReturnPct);
      return { id, name: indicatorName(sorted[0]), items: sorted, best: sorted[0] };
    })
    .sort((a, b) => b.best.result.totalReturnPct - a.best.result.totalReturnPct);
}

/** The bars and settings a saved result was produced with — to run it again and show its chart */
export function savedView(item: SavedStrategy): BacktestSetup {
  const def = getIndicator(item.indicatorId);
  const d = item.data;
  const r = item.result;
  const tfMs = (INTERVAL_MINUTES[item.interval] ?? 60) * 60_000;
  return {
    indicatorId: item.indicatorId,
    params: def ? normalizeParams(def, item.params) : item.params,
    config: item.config,
    // A CSV file that does not name its pair is saved under the file name
    symbol: /^[A-Z0-9]{5,20}$/.test(item.symbol) ? item.symbol : "",
    interval: item.interval,
    span: d.kind === "csv" ? { kind: "csv", file: d.file }
      : d.kind === "range" ? { kind: "range", start: d.start, end: d.end }
        // "latest N bars": the bars it was tested on then, with the same warm-up history before them
        : { kind: "range", start: r.from - r.startIndex * tfMs, end: r.to, evalFrom: r.from },
  };
}
