"use client";

/**
 * One full backtest on forex candles outside the chart page — what `loadBacktest` of /klines is for crypto, with
 * the same result shape, so the result viewer (`BacktestView`) shows it. Used for a row of the Forex test lab
 * and for a forex entry on /saved.
 *
 * The candles come from this device only: looking at a result never spends a credit of the data key. A run of
 * the lab has kept them; when they were deleted since, the error says where to fetch them again.
 */
import type { KlineData } from "@/lib/types/kline";
import { toBars } from "@/lib/engine/math";
import { normalizeHtf } from "@/lib/engine/htf";
import { htfApplies, htfWarmupBars } from "@/lib/engine/registry";
import type { HtfInterval } from "@/lib/engine/types";
import { AbortedError, BacktestPool } from "@/lib/engine/worker/pool";
import { FX_TF_MINUTES, aggregateRows, fxKlines, isFxTf, type FxTf } from "@/lib/forex/bars";
import { fxPair } from "@/lib/forex/pairs";
import type { BacktestSetup, LoadStage, LoadedBacktest } from "@/app/klines/lib/backtest-load";
import { loadFxRows } from "./client";
import { fxNeeds } from "./plan";

// One worker, one job at a time: the pool holds a single dataset, so two setups must never interleave
let pool: BacktestPool | null = null;
let poolData: KlineData[] | null = null;
let chain: Promise<unknown> = Promise.resolve();

function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn, fn);
  chain = p.catch(() => undefined);
  return p;
}

/** The dataset looked at last stays in memory: going through the strategies of one pair + timeframe reads it once */
let last: { key: string; klines: KlineData[]; htf: KlineData[] | null } | null = null;

export async function fxLoadBacktest(setup: BacktestSetup, signal: AbortSignal, onStage?: (s: LoadStage) => void): Promise<LoadedBacktest> {
  const pair = fxPair(setup.symbol);
  if (!pair) throw new Error(`ไม่รู้จักคู่เงิน ${setup.symbol}`);
  if (!isFxTf(setup.interval)) throw new Error(`timeframe ${setup.interval} ใช้กับ forex ไม่ได้`);
  if (setup.span.kind !== "range") throw new Error("ผลนี้ไม่ได้ทดสอบบนช่วงเวลาของข้อมูล forex");
  const tf: FxTf = setup.interval;
  const { start, end, evalFrom } = setup.span;

  const htf = normalizeHtf(setup.config.htf);
  const filtered = htfApplies(htf, FX_TF_MINUTES[tf]);
  const key = `${pair.id}|${tf}|${start}|${end}|${filtered ? `${htf.interval}|${htfWarmupBars(htf)}` : ""}`;
  if (last?.key !== key) {
    onStage?.({ stage: "bars", loaded: 0 });
    const needs = fxNeeds(tf, { kind: "range", start, end }, filtered ? { interval: htf.interval, warmBars: htfWarmupBars(htf) } : null);
    const main = await loadFxRows("", pair.id, needs.main, "cache", signal);
    if (signal.aborted) throw new AbortedError();
    const klines = fxKlines(main.rows.filter((r) => r[0] >= start && r[0] <= end), tf);
    if (klines.length < 50) {
      throw new Error(`ข้อมูล ${pair.symbol} ${tf} ของช่วงนี้ไม่อยู่ในเครื่องแล้ว (${klines.length} แท่ง) — เปิดที่กราฟ Forex แล้วกดดึงข้อมูลช่วงเดียวกันก่อน`);
    }
    let htfKlines: KlineData[] | null = null;
    if (filtered) {
      onStage?.({ stage: "filter" });
      const hours = needs.filter ? (await loadFxRows("", pair.id, needs.filter, "cache", signal)).rows : main.rows;
      if (signal.aborted) throw new AbortedError();
      htfKlines = hours.length ? aggregateRows(hours, htf.interval as FxTf, { stretch: true }) : [];
    }
    last = { key, klines, htf: htfKlines };
  }
  const { klines, htf: htfKlines } = last;
  const bars = toBars(klines);

  let evalBars: number | undefined;
  if (evalFrom !== undefined) {
    let first = bars.time.findIndex((t) => t >= evalFrom);
    if (first < 0) first = bars.length - 1;
    evalBars = Math.max(1, bars.length - first);
  }

  const sets: Partial<Record<HtfInterval, KlineData[]>> = filtered && htfKlines ? { [htf.interval]: htfKlines } : {};
  const result = await exclusive(async () => {
    if (signal.aborted) throw new AbortedError();
    onStage?.({ stage: "run" });
    pool ??= new BacktestPool(1);
    if (poolData !== klines) { pool.setData(klines); poolData = klines; }
    pool.setHtf(sets);
    return pool.run({ indicatorId: setup.indicatorId, params: setup.params, config: setup.config, full: true, evalBars }, signal);
  });
  return { klines, bars, result, evalBars, htfKlines: filtered ? htfKlines : null };
}
