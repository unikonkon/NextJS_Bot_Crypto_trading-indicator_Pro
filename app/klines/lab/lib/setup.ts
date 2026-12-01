/**
 * One backtest of a lab run (strategy × filter × dataset) as the other parts of the app need it:
 * to show it in the result viewer, to open it on the chart page and to save it to /saved.
 */
import type { Interval } from "@/lib/types/kline";
import { getIndicator, normalizeParams } from "@/lib/engine/registry";
import type { BacktestConfig, HtfInterval, IndicatorDef, Params } from "@/lib/engine/types";
import { makeSaved, putSaved, setupKey, type OpenSetup, type SavedData, type SavedStrategy } from "@/lib/saved/strategies";
import { loadBacktest, type BacktestSetup, type LoadedBacktest } from "../../lib/backtest-load";
import { datasetLabel } from "./plan";
import type { LabDatasetState, LabRun } from "./store";

/** Which backtest of a run: strategy id, filter ("id@tf", null = unfiltered) and dataset key */
export interface RowRef {
  s: string;
  f: string | null;
  key: string;
}

export interface RowSetup {
  def: IndicatorDef;
  dataset: LabDatasetState;
  params: Params;
  config: BacktestConfig;
  /** Shown as the coin of a saved entry (the file name when a CSV file does not name its pair) */
  symbol: string;
  interval: Interval;
  data: SavedData;
  /** e.g. "BTC 1h" */
  label: string;
  view: BacktestSetup;
  open: OpenSetup;
  /** `setupKey` of the entry this row is saved as */
  savedKey: string;
}

export function rowSetup(run: LabRun, ref: RowRef): RowSetup | null {
  const dataset = run.datasets.find((x) => x.key === ref.key);
  const def = getIndicator(ref.s);
  if (!dataset || !def) return null;
  const [fid, ftf] = (ref.f ?? "").split("@");
  const params = normalizeParams(def, run.params[ref.s]);
  const config: BacktestConfig = ref.f
    ? { ...run.config, htf: { enabled: true, interval: ftf as HtfInterval, indicator: fid, params: { [fid]: run.params[fid] ?? {} } } }
    : run.config;
  const toNow = run.window?.toNow ?? false;
  const data: SavedData = dataset.file ? { kind: "csv", file: dataset.file } : { kind: "range", start: dataset.start, end: dataset.end, toNow };
  const symbol = dataset.symbol || dataset.key.replace(/\.csv$/, "");
  const interval = (dataset.interval || "1h") as Interval;
  return {
    def, dataset, params, config, symbol, interval, data,
    label: datasetLabel(dataset),
    view: {
      indicatorId: ref.s, params, config, symbol: dataset.symbol, interval,
      span: dataset.file ? { kind: "csv", file: dataset.file } : { kind: "range", start: dataset.start, end: dataset.end },
    },
    open: {
      indicatorId: ref.s, name: def.name, indicatorName: def.name, params, config,
      symbol: dataset.symbol || undefined, interval: (dataset.interval || undefined) as Interval | undefined,
      data, overlays: [],
    },
    savedKey: setupKey({ indicatorId: ref.s, params, config, symbol, interval, data }),
  };
}

/** Save one backtest of a run to /saved. `loaded`: its full result when it is already on screen — otherwise it is run again here. */
export async function saveRow(run: LabRun, ref: RowRef, signal: AbortSignal, loaded?: LoadedBacktest): Promise<SavedStrategy> {
  const st = rowSetup(run, ref);
  if (!st) throw new Error("ไม่พบผลนี้ในรอบการทดสอบแล้ว");
  const got = loaded ?? (await loadBacktest(st.view, signal));
  return putSaved(makeSaved({
    indicatorId: ref.s, indicatorName: st.def.name, params: st.params, config: st.config, symbol: st.symbol, interval: st.interval,
    data: st.data, overlays: [], result: got.result, bars: got.bars, source: "lab",
  }));
}
