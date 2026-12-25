"use client";

/**
 * One full backtest outside the chart page: loads the bars of a tested / saved setup (and the bars of its trend
 * filter), runs it and returns everything a result view needs — the trades, the equity curve and the bars.
 * Used by the result viewer (test lab, /saved) and by "save this row" in the lab.
 */
import { INTERVAL_MINUTES, type Interval, type KlineData } from "@/lib/types/kline";
import { toBars } from "@/lib/engine/math";
import { BTC_WARM_DAYS } from "@/lib/engine/btc";
import { normalizeHtf } from "@/lib/engine/htf";
import { detectTfMinutes, htfApplies, htfWarmupBars } from "@/lib/engine/registry";
import { BTC_FILTER, HTF_MINUTES, type BacktestConfig, type BacktestResult, type Bars, type ExtraSets, type Params } from "@/lib/engine/types";
import { AbortedError, BacktestPool } from "@/lib/engine/worker/pool";
import { loadCsvFile, loadHtfBars } from "./batch";
import { fetchKlinesRange, normalizeKlines } from "./kline-fetch";
import { isKeepEnabled, loadRangeStored, MAX_STORED_BARS } from "./kline-store";

/** Which bars a setup is tested on */
export type BacktestSpan =
  | { kind: "csv"; file: string }
  /** `evalFrom`: only the bars from this time on are evaluated — the ones before are warm-up history */
  | { kind: "range"; start: number; end: number; evalFrom?: number };

export interface BacktestSetup {
  indicatorId: string;
  /** Settings of the indicator */
  params: Params;
  /** Trade settings; its `htf` carries the trend filter (with the filter indicator's own settings) */
  config: BacktestConfig;
  /** Pair, e.g. BTCUSDT ("" when a CSV file does not name it — a trend filter cannot be loaded then) */
  symbol: string;
  interval: Interval;
  span: BacktestSpan;
}

export interface LoadedBacktest {
  klines: KlineData[];
  bars: Bars;
  result: BacktestResult;
  /** Bars evaluated at the end of the data (undefined = everything after the warm-up) */
  evalBars?: number;
  /** Bars of the trend filter's timeframe (null = no filter) */
  htfKlines: KlineData[] | null;
}

export type LoadStage = { stage: "bars"; loaded: number } | { stage: "filter" } | { stage: "run" };

const DAY = 86_400_000;
/** 2017-01-01 UTC — Binance has no klines before 2017 */
const EXCHANGE_START = Date.UTC(2017, 0, 1);

const spanKey = (s: BacktestSetup) =>
  s.span.kind === "csv" ? `csv:${s.span.file}` : `${s.symbol}|${s.interval}|${s.span.start}|${s.span.end}`;

/** Same setup → same key (to tell whether a result on screen still belongs to what was asked for) */
export const setupId = (s: BacktestSetup) => `${s.indicatorId}|${JSON.stringify(s.params)}|${JSON.stringify(s.config)}|${spanKey(s)}|${s.span.kind === "range" ? s.span.evalFrom ?? "" : ""}`;

/** The datasets looked at last stay in memory: going through strategies, or between a few timeframes, loads each once */
const recent = new Map<string, KlineData[]>();
const KEEP_DATASETS = 3;
const KEEP_BARS = 200_000;

async function loadKlines(s: BacktestSetup, signal: AbortSignal, onLoaded: (n: number) => void): Promise<KlineData[]> {
  const key = spanKey(s);
  const had = recent.get(key);
  if (had) {
    recent.delete(key);
    recent.set(key, had);
    return had;
  }
  let klines: KlineData[];
  if (s.span.kind === "csv") {
    klines = await loadCsvFile(s.span.file, signal);
  } else {
    const { start, end } = s.span;
    const expected = Math.ceil((end - start) / (INTERVAL_MINUTES[s.interval] * 60_000));
    klines = isKeepEnabled() && expected <= MAX_STORED_BARS
      ? (await loadRangeStored(s.symbol, s.interval, start, end, signal, onLoaded)).rows
      : normalizeKlines(await fetchKlinesRange(s.symbol, s.interval, start, end, signal, onLoaded));
  }
  recent.set(key, klines);
  let total = [...recent.values()].reduce((n, r) => n + r.length, 0);
  for (const [k, r] of recent) {
    if (k === key || (recent.size <= KEEP_DATASETS && total <= KEEP_BARS)) break;
    recent.delete(k);
    total -= r.length;
  }
  return klines;
}

/** Daily BTC candles of the "look at BTC too" filter, with the history its 200-day average needs */
export function loadBtcBars(firstTime: number, end: number): Promise<KlineData[]> {
  const from = Math.max(EXCHANGE_START, Math.floor(firstTime / DAY - BTC_WARM_DAYS) * DAY);
  return loadHtfBars(BTC_FILTER.symbol, BTC_FILTER.interval, from, end);
}

// One worker, one job at a time: the pool holds a single dataset, so two setups must never interleave
let pool: BacktestPool | null = null;
let poolData: KlineData[] | null = null;
let chain: Promise<unknown> = Promise.resolve();

function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn, fn);
  chain = p.catch(() => undefined);
  return p;
}

export async function loadBacktest(setup: BacktestSetup, signal: AbortSignal, onStage?: (s: LoadStage) => void): Promise<LoadedBacktest> {
  const klines = await loadKlines(setup, signal, (n) => onStage?.({ stage: "bars", loaded: n }));
  if (signal.aborted) throw new AbortedError();
  if (klines.length < 50) throw new Error(`ข้อมูลไม่พอ (${klines.length} แท่ง)`);
  const bars = toBars(klines);
  const tfMinutes = detectTfMinutes(bars) || INTERVAL_MINUTES[setup.interval] || 60;
  const tfMs = tfMinutes * 60_000;

  // Bars of the trend filter's timeframe, with history before the first bar for its warm-up
  const htf = normalizeHtf(setup.config.htf);
  let htfKlines: KlineData[] | null = null;
  const sets: ExtraSets<KlineData[]> = {};
  if (htfApplies(htf, tfMinutes)) {
    if (!setup.symbol) throw new Error("ไฟล์นี้ไม่ได้ระบุคู่เหรียญ — โหลดข้อมูลของตัวกรองเทรนด์ใหญ่ไม่ได้");
    onStage?.({ stage: "filter" });
    const from = Math.max(EXCHANGE_START, Math.floor((klines[0].openTime - htfWarmupBars(htf) * HTF_MINUTES[htf.interval] * 60_000) / DAY) * DAY);
    htfKlines = await loadHtfBars(setup.symbol, htf.interval, from, klines[klines.length - 1].openTime + tfMs);
    sets[htf.interval] = htfKlines;
    if (signal.aborted) throw new AbortedError();
  }
  if (setup.config.btcFilter) {
    onStage?.({ stage: "filter" });
    sets.btc = await loadBtcBars(klines[0].openTime, klines[klines.length - 1].openTime + tfMs);
    if (signal.aborted) throw new AbortedError();
  }

  const evalFrom = setup.span.kind === "range" ? setup.span.evalFrom : undefined;
  let evalBars: number | undefined;
  if (evalFrom !== undefined) {
    let first = bars.time.findIndex((t) => t >= evalFrom);
    if (first < 0) first = bars.length - 1;
    evalBars = Math.max(1, bars.length - first);
  }

  const result = await exclusive(async () => {
    if (signal.aborted) throw new AbortedError();
    onStage?.({ stage: "run" });
    pool ??= new BacktestPool(1);
    if (poolData !== klines) { pool.setData(klines); poolData = klines; }
    pool.setHtf(sets);
    return pool.run({ indicatorId: setup.indicatorId, params: setup.params, config: setup.config, full: true, evalBars }, signal);
  });
  return { klines, bars, result, evalBars, htfKlines };
}
