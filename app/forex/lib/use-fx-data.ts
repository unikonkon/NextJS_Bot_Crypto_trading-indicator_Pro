"use client";

import { useEffect, useRef, useState } from "react";
import type { HtfInterval } from "@/lib/engine/types";
import type { KlineData } from "@/lib/types/kline";
import { aggregateRows, fxKlines, type FxRow, type FxTf } from "@/lib/forex/bars";
import type { FxDayUsage } from "@/lib/forex/usage";
import { FxError, loadFxRows, type FxLoad, type FxLoadMode } from "./client";
import { fxFilterHours, fxNeeds, sourceKey, type FxSource } from "./plan";

export interface FxData {
  /** Candles of the chart timeframe, oldest first (the one in progress included) */
  klines: KlineData[];
  /** Candles of the big-trend filter's timeframe (empty object: no filter) */
  htf: Partial<Record<HtfInterval, KlineData[]>>;
  /** What the candles belong to — a result is only shown for the data it was computed on */
  id: string;
  /** Fewer candles than asked for, and the provider has no more (or the cap was reached) */
  short: boolean;
}

/** How what is on the chart relates to what the device keeps */
export interface FxDataInfo {
  /** When the newest candles were fetched (ms) — null: nothing is kept */
  savedAt: number | null;
  /** Older candles the chart needs are not on the device */
  lacking: boolean;
  /** Newer candles exist than the device has (and the chart runs up to now) */
  stale: boolean;
  /** Requests (credits) a fetch of what is lacking would make — an estimate, 0 = nothing to fetch */
  credits: number;
}

/** A fetch asked for by a button, for one pair and timeframe ("EURUSD|1h") */
export interface FxRequest {
  nonce: number;
  /** "fill": what is lacking · "refresh": the newest candles too */
  mode: "fill" | "refresh";
  sel: string;
}

export interface FxDataState {
  data: FxData | null;
  info: FxDataInfo | null;
  loading: boolean;
  /** The provider is being asked (credits are spent) — not just the device's copy read */
  fetching: boolean;
  /** "12,400 แท่ง" / waiting for the per-minute allowance */
  progress: string | null;
  error: FxError | null;
}

/**
 * Candles for the Forex chart from what this device keeps: the candles of `tf` for the source, and — for the
 * big-trend filter — the candles of its timeframe over the same period plus its warm-up.
 *
 * Opening the page, changing the pair, the timeframe or a setting never contacts the data provider. Only a
 * new `request` (a button) does, for the pair and timeframe it was made on.
 */
export function useFxData(p: {
  key: string;
  pair: string;
  tf: FxTf;
  source: FxSource;
  filter: { interval: HtfInterval; warmBars: number } | null;
  request: FxRequest;
  /** Today's count of spent credits, whenever a request reports it */
  onUsage?: (u: FxDayUsage) => void;
}): FxDataState {
  const [state, setState] = useState<FxDataState>({ data: null, info: null, loading: false, fetching: false, progress: null, error: null });
  const { key, pair, tf, request, onUsage } = p;
  const latest = p.source.kind === "latest" ? p.source.count : 0;
  const start = p.source.kind === "range" ? p.source.start : 0;
  const end = p.source.kind === "range" ? p.source.end : null;
  const fInterval = p.filter?.interval ?? null;
  const fWarm = p.filter?.warmBars ?? 0;
  /** The last request that was carried out (or dropped because the chart had moved on) */
  const done = useRef(0);

  useEffect(() => {
    if (!key) return;
    const ctrl = new AbortController();
    const source: FxSource = latest ? { kind: "latest", count: latest } : { kind: "range", start, end };
    const asked = request.nonce !== done.current && request.sel === `${pair}|${tf}` ? request.mode : "cache";

    const load = async (mode: FxLoadMode): Promise<Pick<FxDataState, "data" | "info">> => {
      const needs = fxNeeds(tf, source, fInterval ? { interval: fInterval, warmBars: fWarm } : null);
      const note = (label: string) => (pr: { bars: number; waiting: boolean }) => {
        if (mode !== "cache") setState((s) => ({ ...s, progress: pr.waiting ? "โควตานาทีนี้หมด — รอสักครู่แล้วโหลดต่อเอง" : `${label} ${pr.bars.toLocaleString()} แท่ง` }));
      };
      const main = await loadFxRows(key, pair, needs.main, mode, ctrl.signal, note(`${pair} ${needs.main.tf}`));
      if (main.usage) onUsage?.(main.usage);
      let extra: FxLoad | null = null;
      if (needs.filter) {
        extra = await loadFxRows(key, pair, needs.filter, mode, ctrl.signal, note(`${pair} 1h (ตัวกรอง)`));
        if (extra.usage) onUsage?.(extra.usage);
      }

      // The chart's own candles: with a 1h base the rows also hold the filter's warm-up before the period
      let rows: FxRow[] = main.rows;
      if (source.kind === "range") rows = rows.filter((r) => r[0] >= source.start && (source.end === null || r[0] <= source.end));
      let klines = fxKlines(rows, tf);
      if (source.kind === "latest") klines = klines.slice(-source.count);
      const hours = extra?.rows ?? main.rows;
      const htf: FxData["htf"] = fInterval && fxFilterHours(fInterval) && hours.length ? { [fInterval]: aggregateRows(hours, fInterval as FxTf, { stretch: true }) } : {};

      const blocks = extra ? [main, extra] : [main];
      const lacking = blocks.some((b) => b.lack.older);
      const last = klines[klines.length - 1];
      return {
        data: {
          klines, htf,
          id: `${pair}|${tf}|${sourceKey(source)}|${fInterval ?? ""}|${fWarm}|${klines.length}|${last?.openTime ?? 0}|${last?.close ?? ""}|${main.block.rows}|${extra?.block.rows ?? 0}`,
          // Nothing more can be fetched, and it is less than what was asked for
          short: !lacking && klines.length > 0 && (source.kind === "latest" ? klines.length < source.count : klines[0].openTime > source.start + 4 * 86_400_000),
        },
        info: {
          savedAt: main.block.rows ? main.block.savedAt : null,
          lacking,
          stale: blocks.some((b) => b.lack.newer),
          credits: blocks.reduce((n, b) => n + b.lack.credits, 0),
        },
      };
    };

    void (async () => {
      setState((s) => ({ ...s, loading: true, fetching: asked !== "cache", progress: null, error: null }));
      try {
        const next = await load(asked);
        if (ctrl.signal.aborted) return;
        done.current = request.nonce;
        setState({ ...next, loading: false, fetching: false, progress: null, error: null });
      } catch (err) {
        if (ctrl.signal.aborted) return;
        done.current = request.nonce;
        const error = err instanceof FxError ? err : new FxError(err instanceof Error ? err.message : String(err), 0);
        // What was fetched before the failure is kept on the device: show that
        const kept = asked === "cache" ? null : await load("cache").catch(() => null);
        if (ctrl.signal.aborted) return;
        setState((s) => ({ ...s, ...(kept ?? {}), loading: false, fetching: false, progress: null, error }));
      }
    })();
    return () => ctrl.abort();
  }, [key, pair, tf, latest, start, end, fInterval, fWarm, request, onUsage]);

  return state;
}
