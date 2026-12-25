"use client";

/**
 * "What would it be?" — runs every option next to the current setup, so a button can show its result before it is
 * tapped. On its own small worker pool: the chart's own test is never held up or cancelled by these.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { isRuined } from "@/lib/engine/backtest";
import type { BacktestConfig, BacktestStats, ExtraSets, Params, TimeGrid, TradeEnds } from "@/lib/engine/types";
import { AbortedError, BacktestPool } from "@/lib/engine/worker/pool";
import type { Interval, KlineData } from "@/lib/types/kline";
import { loadBacktest, type BacktestSpan } from "./backtest-load";

export interface PreviewJob {
  indicatorId: string;
  params: Params;
  config: BacktestConfig;
}
export interface Preview {
  ret: number;
  dd: number;
  trades: number;
  winRate: number;
  ruined: boolean;
  spark?: number[];
  /** Equity at the times of the grid asked for, % — comparable point by point with the other previews */
  line?: number[];
  /** Best and worst trade */
  ends?: TradeEnds;
  /** Could not be tested (not enough bars, invalid settings) — the numbers are 0 */
  error?: string;
}

export const previewKey = (j: PreviewJob) => `${j.indicatorId}|${JSON.stringify(j.params)}|${JSON.stringify(j.config)}`;

export const toPreview = (r: BacktestStats, more: Pick<Preview, "spark" | "line" | "ends"> = {}): Preview => ({
  ret: r.totalReturnPct, dd: r.maxDrawdownPct, trades: r.totalTrades, winRate: r.winRate, ruined: isRuined(r), ...more,
});
const failed = (err: unknown): Preview => ({ ret: 0, dd: 0, trades: 0, winRate: 0, ruined: false, error: err instanceof Error ? err.message : String(err) });

let pool: BacktestPool | null = null;
let poolData: KlineData[] | null = null;
let poolSets: ExtraSets<KlineData[]> | null = null;

function previewPool(): BacktestPool {
  // Each worker holds its own copy of the bars — two are enough on a phone
  pool ??= new BacktestPool((navigator.hardwareConcurrency || 4) > 6 ? 3 : 2);
  return pool;
}

interface Store {
  /** The data the results belong to */
  token: string;
  map: Record<string, Preview>;
}
const EMPTY: Record<string, Preview> = {};
/** Results of settings tried long ago are dropped past this */
const MAX_KEPT = 500;

/**
 * Results of `jobs` on the bars. Kept per `token` (what the bars are); while newer bars are being tested the old
 * numbers stay on screen, so the buttons do not blink at every candle.
 * `ready` = what an option needs besides the bars has been loaded.
 */
export function usePreviews(p: {
  klines: KlineData[];
  sets: ExtraSets<KlineData[]>;
  evalBars?: number;
  /** Times to read every equity curve at (goes with the bars, so with `token`) */
  grid?: TimeGrid;
  token: string;
  jobs: PreviewJob[];
  ready: (j: PreviewJob) => boolean;
  enabled: boolean;
}): Record<string, Preview> {
  const { klines, sets, evalBars, grid, token, jobs, ready, enabled } = p;
  const [store, setStore] = useState<Store>({ token: "", map: EMPTY });
  const [old, setOld] = useState<Store>({ token: "", map: EMPTY });
  /** What is done already, read without re-running the effect at every single result */
  const doneRef = useRef<Store>({ token: "", map: EMPTY });

  useEffect(() => {
    if (!enabled || !klines.length) return;
    if (doneRef.current.token !== token) {
      // Same data with newer bars: the previous numbers are shown until the new ones arrive
      const before = doneRef.current;
      const sameData = before.token.split("|")[0] === token.split("|")[0];
      doneRef.current = { token, map: {} };
      setOld(sameData ? before : { token: "", map: EMPTY });
      setStore(doneRef.current);
    }
    // Finished just before the settings changed, not on screen yet (the same object otherwise: no re-render)
    setStore(doneRef.current);
    const seen = new Set<string>();
    const todo = jobs.filter((j) => {
      const k = previewKey(j);
      if (seen.has(k) || doneRef.current.map[k] || !ready(j)) return false;
      seen.add(k);
      return true;
    });
    if (!todo.length) return;
    const ctrl = new AbortController();
    const w = previewPool();
    if (poolData !== klines) { w.setData(klines); poolData = klines; }
    if (poolSets !== sets) { w.setHtf(sets); poolSets = sets; }

    // Results arrive in quick succession: shown together a few times a second
    let batch: Record<string, Preview> = {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      if (ctrl.signal.aborted) return;
      const map = { ...doneRef.current.map, ...batch };
      batch = {};
      const keys = Object.keys(map);
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_KEPT))) delete map[k];
      doneRef.current = { token, map };
      setStore(doneRef.current);
    };
    for (const j of todo) {
      w.run({ ...j, full: false, evalBars, grid, ends: true }, ctrl.signal)
        .then((r) => toPreview(r, { spark: r.spark, line: r.onGrid ? Array.from(r.onGrid) : undefined, ends: r.ends }), (err) => { if (err instanceof AbortedError) throw err; return failed(err); })
        .then((r) => {
          if (ctrl.signal.aborted) return;
          batch[previewKey(j)] = r;
          timer ??= setTimeout(flush, 120);
        })
        .catch(() => { /* cancelled: newer settings or bars are being tested */ });
    }
    return () => {
      // What finished but was not shown yet is still right for this data
      if (timer) { clearTimeout(timer); doneRef.current = { token, map: { ...doneRef.current.map, ...batch } }; }
      ctrl.abort();
    };
  }, [enabled, klines, sets, evalBars, grid, token, jobs, ready]);

  return useMemo(() => (store.token === token ? { ...old.map, ...store.map } : store.map), [store, old, token]);
}

export interface TfJob extends PreviewJob {
  interval: Interval;
  symbol: string;
  span: BacktestSpan;
}
export const tfKey = (j: TfJob) => `${previewKey(j)}|${j.symbol}|${j.interval}|${JSON.stringify(j.span)}`;

/** The same setup on other timeframes: needs other bars, so one after another and only when the rest is done */
export function useTfPreviews(jobs: TfJob[], enabled: boolean): Record<string, Preview> {
  const [map, setMap] = useState<Record<string, Preview>>(EMPTY);
  const doneRef = useRef(map);
  useEffect(() => { doneRef.current = map; }, [map]);
  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    // Turning the dial quickly must not start a download for every step
    const t = setTimeout(async () => {
      for (const j of jobs) {
        const k = tfKey(j);
        const had = doneRef.current[k];
        if (had && !had.error) continue;
        const r = await loadBacktest(j, ctrl.signal).then((x) => toPreview(x.result), (err) => (ctrl.signal.aborted ? null : failed(err)));
        if (ctrl.signal.aborted || !r) return;
        setMap((prev) => {
          const keys = Object.keys(prev);
          const kept = keys.length > MAX_KEPT ? Object.fromEntries(keys.slice(-100).map((x) => [x, prev[x]])) : prev;
          return { ...kept, [k]: r };
        });
      }
    }, 400);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [jobs, enabled]);
  return map;
}
