/**
 * One backtest of a Forex lab run (strategy × filter × dataset) as the other parts of the app need it: to show
 * it in the result viewer, to open it on the Forex chart page and to save it to /saved.
 * The forex counterpart of app/klines/lab/lib/setup — the trade settings carry the fee of the dataset's pair.
 */
import type { Interval } from "@/lib/types/kline";
import { getIndicator, normalizeParams } from "@/lib/engine/registry";
import type { BacktestConfig, HtfInterval, IndicatorDef, Params } from "@/lib/engine/types";
import { makeSaved, putSaved, setupKey, type SavedData, type SavedStrategy } from "@/lib/saved/strategies";
import type { BacktestSetup, LoadedBacktest } from "@/app/klines/lib/backtest-load";
import type { RowRef } from "@/app/klines/lab/lib/setup";
import { fxLoadBacktest } from "../../lib/backtest-load";
import type { FxOpen } from "../../lib/open";
import { fxSetLabel } from "./plan";
import { fxTraded } from "./runner";
import type { FxLabDatasetState, FxLabRun } from "./store";

export interface FxRowSetup {
  def: IndicatorDef;
  dataset: FxLabDatasetState;
  params: Params;
  config: BacktestConfig;
  /** Pair id, e.g. EURUSD */
  symbol: string;
  interval: Interval;
  data: SavedData;
  /** e.g. "EUR/USD 1h" */
  label: string;
  view: BacktestSetup;
  open: FxOpen;
  /** `setupKey` of the entry this row is saved as */
  savedKey: string;
}

export function fxRowSetup(run: FxLabRun, ref: RowRef): FxRowSetup | null {
  const dataset = run.datasets.find((x) => x.key === ref.key);
  const def = getIndicator(ref.s);
  if (!dataset || !def) return null;
  const [fid, ftf] = (ref.f ?? "").split("@");
  const params = normalizeParams(def, (ref.p ? run.variants?.[ref.s]?.[ref.p] : undefined) ?? run.params[ref.s]);
  const stop = ref.x ? dataset.stops?.[ref.x] : undefined;
  const base = fxTraded(run, dataset);
  const traded: BacktestConfig = stop ? { ...base, stopLoss: stop.sl, takeProfit: stop.tp } : base;
  const config: BacktestConfig = ref.f
    ? { ...traded, htf: { enabled: true, interval: ftf as HtfInterval, indicator: fid, params: { [fid]: run.params[fid] ?? {} } } }
    : traded;
  // The period that was tested, as it was — a saved entry is run again on exactly these candles
  const data: SavedData = { kind: "range", start: dataset.start, end: dataset.end, toNow: false };
  const interval = dataset.interval as Interval;
  return {
    def, dataset, params, config, symbol: dataset.symbol, interval, data,
    label: fxSetLabel(dataset),
    view: { indicatorId: ref.s, params, config, symbol: dataset.symbol, interval, span: { kind: "range", start: dataset.start, end: dataset.end } },
    open: {
      pair: dataset.symbol, tf: dataset.interval, indicatorId: ref.s, params, config,
      range: { start: dataset.start, end: run.window?.toNow ? null : dataset.end },
    },
    savedKey: setupKey({ indicatorId: ref.s, params, config, symbol: dataset.symbol, interval, data }),
  };
}

/** Save one backtest of a run to /saved. `loaded`: its full result when it is already on screen — otherwise it is run again here. */
export async function saveFxRow(run: FxLabRun, ref: RowRef, signal: AbortSignal, loaded?: LoadedBacktest): Promise<SavedStrategy> {
  const st = fxRowSetup(run, ref);
  if (!st) throw new Error("ไม่พบผลนี้ในรอบการทดสอบแล้ว");
  const got = loaded ?? (await fxLoadBacktest(st.view, signal));
  return putSaved(makeSaved({
    indicatorId: ref.s, indicatorName: st.def.name, params: st.params, config: st.config, symbol: st.symbol, interval: st.interval,
    data: st.data, overlays: [], result: got.result, bars: got.bars, source: "lab", market: "forex",
  }));
}
