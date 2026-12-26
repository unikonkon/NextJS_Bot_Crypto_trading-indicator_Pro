"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BellRinging, BookmarkSimple, CaretDown, CaretRight, Faders, Flask, Funnel, Info, ListNumbers, Plus, Robot, SlidersHorizontal, X, Warning, Eye, EyeSlash } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { Sheet } from "@/components/ui/sheet";
import { INTERVAL_MINUTES, INTERVALS, type Interval, type KlineData } from "@/lib/types/kline";
import { toBars } from "@/lib/engine/math";
import { detectTfMinutes, getIndicator, htfApplies, htfIndicator, htfIndicatorWarmup, htfWarmupBars, listIndicators, normalizeParams, warmupOf } from "@/lib/engine/registry";
import { HTF_CHOICES, htfTrend, normalizeHtf } from "@/lib/engine/htf";
import { getPool, AbortedError } from "@/lib/engine/worker/pool";
import { costText } from "@/lib/engine/labels";
import type { Ahead } from "@/lib/engine/ahead";
import { BTC_FILTER, DEFAULT_CONFIG, HTF_LABELS, type BacktestConfig, type BacktestResult, type Bars, type ExtraSets, type HtfInterval, type Trade, type TradeMode, type PanePlot, type Params } from "@/lib/engine/types";
import { BTC_WARM_DAYS, btcGate } from "@/lib/engine/btc";
import { useKlineData } from "./lib/use-kline-data";
import { CRYPTO_CONFIG, CRYPTO_INTERVAL, CRYPTO_STRATEGY, onNewDefaults, prepareDefaults, twoYearsAgo } from "./lib/defaults";
import { filterForTimeframe } from "./lib/filter";
import { DIRECTION_PARAM } from "@/lib/engine/indicators/position-machine";
import { hasDirection, styleOf, withMode } from "./lib/styles";
import { EMPTY_HISTORY, historyReducer, snapshot, type ChartSetup } from "./lib/try-history";
import { MAX_STORED_BARS } from "./lib/kline-store";
import { useHtfSets, type HtfWant } from "./lib/use-htf-data";
import { useLocalState } from "./lib/use-local-state";
import { useMediaQuery } from "./lib/use-media";
import { IntervalBar, isOtherInterval, TopBar } from "./ui/top-bar";
import { SignalBanner, StatsStrip, type BtcStatus } from "./ui/summary";
import { DataSheet } from "./ui/data-sheet";
import PriceChart, { type ChartIndicator } from "./ui/price-chart";
import { IndicatorPicker } from "./ui/indicator-picker";
import { IndicatorList } from "./ui/indicator-info";
import { StrategyPanel, type HtfStatus } from "./ui/strategy-panel";
import { TryPanel, type TryChange } from "./ui/try-panel";
import { ResultsPanel } from "./ui/results-panel";
import { SymbolPicker } from "./ui/symbol-picker";
import { LabTestSheet } from "./ui/lab-test-sheet";
import { TradeNav } from "./ui/trade-nav";
import { WINS_COINS } from "./lib/coin-wins";
import { LAB_TFS, planDate, requestLabRun, sendToLab, type LabPlan } from "./lab/lib/plan";
import type { CsvFileInfo } from "@/app/api/dataShowUI/route";
import { makePreset, savePreset } from "@/lib/trading/presets";
import { listSaved, makeSaved, onSavedChange, putSaved, readStartup, replaceSaved, setupKey, startupDone, type SavedData } from "@/lib/saved/strategies";

/** Upper bound of bars fetched (evaluation window + warm-up) — 50 Binance requests */
const MAX_BARS = 50_000;
const DAY = 86_400_000;

/** `next` is `prev` with bars added at the end (the last one may have moved — it was still forming) */
function extendsBars(next: Bars, prev: Bars): boolean {
  const n = prev.length;
  return n > 0 && next.length >= n && next.time[0] === prev.time[0] && next.time[n - 1] === prev.time[n - 1];
}

export default function KlinesPage() {
  const router = useRouter();
  const data = useKlineData();

  // ─── Persisted preferences ────────────────────────────────
  // Before they are read below (effects run in this order)
  useEffect(prepareDefaults, []);
  const [symbol, setSymbol] = useLocalState("klines.symbol", "BTCUSDT");
  const [interval, setInterval] = useLocalState<Interval>("klines.interval", CRYPTO_INTERVAL);
  /** Last timeframe picked from "others": stays on the timeframe bar as a button */
  const [otherInterval, setOtherInterval] = useLocalState<Interval | null>("klines.otherInterval", null);
  const [limit, setLimit] = useLocalState("klines.limit", 1000);
  /** A quick range up to the present ("1 year"…) chosen instead of the latest N bars: from this time on (null = latest N) */
  const [rangeFrom, setRangeFrom] = useLocalState<number | null>("klines.rangeFrom", null);
  /** That start is the app's own (two years), not a period picked by hand: short timeframes load less of it */
  const [rangeAuto, setRangeAuto] = useLocalState("klines.rangeAuto", false);
  /** Timeframe the big-trend filter returns to when the chart leaves the daily one (see filterForTimeframe) */
  const [htfBack, setHtfBack] = useLocalState<HtfInterval | null>("klines.htfBack", null);
  /** Offer the new starting setup once, on a device that was used before it existed */
  const [offerDefaults, setOfferDefaults] = useLocalState("klines.newDefaultsHint", false);
  /** Strip under the chart: when the setup before the last change held a position */
  const [showBefore, setShowBefore] = useLocalState("klines.showBefore", true);
  const [strategyId, setStrategyId] = useLocalState("klines.strategy", CRYPTO_STRATEGY);
  const [paramsById, setParamsById] = useLocalState<Record<string, Params>>("klines.params", {});
  const [config, setConfig] = useLocalState<BacktestConfig>("klines.config", CRYPTO_CONFIG);
  const [favorites, setFavorites] = useLocalState<string[]>("klines.favorites", []);
  const [overlayIds, setOverlayIds] = useLocalState<string[]>("klines.overlays", []);
  const [showTrades, setShowTrades] = useLocalState("klines.showTrades", true);
  /** Explanations of the chart's indicators, opened from the chart toolbar */
  const [showInfo, setShowInfo] = useLocalState("klines.chartInfo", false);
  /** Coins (pairs) ticked in the coin picker to test in the lab */
  const [batchCoins, setBatchCoins] = useLocalState<string[]>("klines.batchCoins", []);
  const [symOpen, setSymOpen] = useState<null | "single" | "multi">(null);

  // Set once the persisted values are loaded and the startup strategy (if any) is applied — the first fetch waits for it
  const [ready, setReady] = useState(false);

  // ─── UI state ─────────────────────────────────────────────
  /** Strategy settings: a sheet below `lg` (the page there is chart + results); a column beside the chart from `lg` up */
  const [strategyOpen, setStrategyOpen] = useState(false);
  /** Shelf of styles with pictures and results */
  const [shelfOpen, setShelfOpen] = useState(false);
  const [picker, setPicker] = useState<null | "strategy" | "overlay">(null);
  const [dataOpen, setDataOpen] = useState(false);
  const [dataTab, setDataTab] = useState<"latest" | "range" | "csv" | undefined>(undefined);
  const openData = useCallback((tab?: "latest" | "range" | "csv") => { setDataTab(tab); setDataOpen(true); }, []);
  const isDesktop = useMediaQuery("(min-width: 1024px)", true);
  const resultsRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<HTMLElement>(null);

  // ─── Strategy ─────────────────────────────────────────────
  const def = getIndicator(strategyId) ?? listIndicators()[0];
  const params = useMemo(() => normalizeParams(def, paramsById[def.id]), [def, paramsById]);

  const setParam = useCallback((key: string, v: number) => {
    setParamsById((prev) => ({ ...prev, [def.id]: { ...normalizeParams(def, prev[def.id]), [key]: v } }));
  }, [def, setParamsById]);
  const resetParams = useCallback(() => {
    // The direction is a choice of its own, not one of the numbers being reset
    setParamsById((prev) => {
      const next = { ...prev };
      delete next[def.id];
      return hasDirection(def) ? { ...next, [def.id]: { ...normalizeParams(def, {}), [DIRECTION_PARAM.key]: normalizeParams(def, prev[def.id])[DIRECTION_PARAM.key] } } : next;
    });
  }, [def, setParamsById]);
  const toggleFavorite = useCallback((id: string) => {
    setFavorites((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }, [setFavorites]);

  // ─── Chart indicators: strategy + extra overlays ──────────
  const chartIndicators = useMemo<ChartIndicator[]>(() => {
    const list: ChartIndicator[] = [{ def, params, isStrategy: true }];
    for (const id of overlayIds) {
      if (id === def.id) continue;
      const d = getIndicator(id);
      if (d) list.push({ def: d, params: normalizeParams(d, paramsById[id]), isStrategy: false });
    }
    return list;
  }, [def, params, overlayIds, paramsById]);

  // ─── Data: evaluation window + automatic warm-up history ──
  const bars = useMemo<Bars>(() => toBars(data.klines), [data.klines]);
  const sourceRef = useRef(data.source);
  useEffect(() => { sourceRef.current = data.source; }, [data.source]);
  const { loadLatest, loadRange, setError } = data;

  /** "Latest N bars" = evaluate the last N bars; the warm-up history is fetched on top */
  const isLatest = !data.source || data.source.kind === "latest";
  const evalBars = isLatest ? limit : undefined;
  const tfMinutes = INTERVAL_MINUTES[interval] ?? 60;
  const strategyWarmup = useMemo(() => warmupOf(def, params, tfMinutes), [def, params, tfMinutes]);
  const neededWarmup = useMemo(
    () => Math.max(0, ...chartIndicators.map((c) => warmupOf(c.def, c.params, tfMinutes))),
    [chartIndicators, tfMinutes],
  );
  const desiredTotal = Math.min(MAX_BARS, limit + neededWarmup);
  const desiredRef = useRef(desiredTotal);
  useEffect(() => { desiredRef.current = desiredTotal; }, [desiredTotal]);
  const requestedRef = useRef("");
  const rangeFromRef = useRef(rangeFrom);
  const rangeAutoRef = useRef(rangeAuto);
  useEffect(() => { rangeFromRef.current = rangeFrom; rangeAutoRef.current = rangeAuto; }, [rangeFrom, rangeAuto]);
  /** Where a range up to now starts on `tf`: two years of 1-minute bars would be a million — the app's own period is cut to what loads quickly */
  const rangeStart = useCallback((from: number, tf: Interval) => (
    rangeAutoRef.current ? Math.max(from, Math.floor((Date.now() - MAX_BARS * INTERVAL_MINUTES[tf] * 60_000) / DAY) * DAY) : from
  ), []);

  /** Market switched to match data that is loaded separately (a CSV file, a saved range) — that change must not fetch "latest" ("*" = whatever the market is) */
  const csvMarketRef = useRef("");

  // Reload when the market changes
  useEffect(() => {
    if (!ready) return;
    if (csvMarketRef.current === "*" || csvMarketRef.current === `${symbol}|${interval}`) { csvMarketRef.current = ""; return; }
    csvMarketRef.current = "";
    const src = sourceRef.current;
    if (src?.kind === "range") {
      if (src.toNow) loadRange(symbol, interval, rangeStart(rangeFromRef.current ?? src.start, interval), Date.now(), true);
      else loadRange(symbol, interval, src.start, src.end, false);
      return;
    }
    // First load of a visit: the range chosen last time, up to now (unless this timeframe makes it too long to store)
    const from = src ? null : rangeFromRef.current;
    if (from !== null && (Date.now() - rangeStart(from, interval)) / (INTERVAL_MINUTES[interval] * 60_000) <= MAX_STORED_BARS) {
      loadRange(symbol, interval, rangeStart(from, interval), Date.now(), true);
      return;
    }
    requestedRef.current = `${symbol}|${interval}|${desiredRef.current}`;
    loadLatest(symbol, interval, desiredRef.current);
  }, [ready, symbol, interval, loadLatest, loadRange, rangeStart]);

  // Fetch more history when a strategy needs a longer warm-up than what is loaded
  useEffect(() => {
    if (!ready || data.loading || data.updating || !isLatest || data.klines.length === 0 || bars.length >= desiredTotal) return;
    const key = `${symbol}|${interval}|${desiredTotal}`;
    if (requestedRef.current === key) return; // already asked — the exchange may simply have less history
    requestedRef.current = key;
    loadLatest(symbol, interval, desiredTotal);
  }, [ready, data.loading, data.updating, data.klines.length, isLatest, bars.length, desiredTotal, symbol, interval, loadLatest]);

  // ─── Higher-timeframe trend filter ────────────────────────
  // The filter of this strategy (config.htf) — found in the test lab, which tries filters × timeframes against no filter.
  const htfCfg = useMemo(() => normalizeHtf(config.htf), [config.htf]);
  const htfInd = useMemo(() => htfIndicator(htfCfg), [htfCfg]);
  // Same bar spacing the engine detects, so a CSV of another timeframe is handled correctly
  const dataTfMinutes = bars.length > 1 ? detectTfMinutes(bars) : tfMinutes;
  const htfActive = htfApplies(htfCfg, dataTfMinutes);
  const htfLabel = `${htfInd.def.name} ${HTF_LABELS[htfCfg.interval]}`;

  const htfWants = useMemo<HtfWant[]>(
    () => (htfActive ? [{ interval: htfCfg.interval, warmBars: htfWarmupBars(htfCfg) }] : []),
    [htfActive, htfCfg],
  );

  const csvSymbol = data.source?.kind === "csv" ? /^([A-Z0-9]{5,})_/.exec(data.source.file)?.[1] : undefined;
  const htf = useHtfSets({
    symbol: csvSymbol ?? symbol,
    wants: htfWants,
    firstTime: bars.length ? bars.time[0] : null,
    lastTime: bars.length ? bars.time[bars.length - 1] : null,
    ltfMinutes: dataTfMinutes,
    attempt: data.loadedAt?.getTime(),
  });
  // "Look at BTC too": BTC's daily candles, whatever coin is on the chart
  const btcOn = !!config.btcFilter;
  const btcWants = useMemo<HtfWant[]>(() => (btcOn ? [{ interval: BTC_FILTER.interval, warmBars: BTC_WARM_DAYS }] : []), [btcOn]);
  const btc = useHtfSets({
    symbol: BTC_FILTER.symbol,
    wants: btcWants,
    firstTime: bars.length ? bars.time[0] : null,
    lastTime: bars.length ? bars.time[bars.length - 1] : null,
    ltfMinutes: dataTfMinutes,
    attempt: data.loadedAt?.getTime(),
  });
  const btcKlines = btcOn ? btc.sets[BTC_FILTER.interval] ?? null : null;
  const btcError = btcOn && btc.error ? `โหลดข้อมูล BTC รายวันไม่สำเร็จ: ${btc.error.message}` : null;
  const btcStatus = useMemo<BtcStatus | null>(() => {
    if (!btcOn) return null;
    const state = btcKlines && bars.length ? btcGate(bars, toBars(btcKlines), dataTfMinutes)[bars.length - 1] : null;
    return { loading: !btcKlines && !btcError, error: btcError, state };
  }, [btcOn, btcKlines, btcError, bars, dataTfMinutes]);

  const htfKlines = htfActive ? htf.sets[htfCfg.interval] ?? null : null;
  const htfError = htfActive && htf.error?.interval === htfCfg.interval ? `โหลดข้อมูล ${HTF_LABELS[htf.error.interval]} ไม่สำเร็จ: ${htf.error.message}` : null;
  const htfReady = (!htfActive || !!htfKlines) && (!btcOn || !!btcKlines);
  /** Only what this setup uses: candles kept for another filter must not restart the test */
  const htfTf = htfCfg.interval;
  const sets = useMemo<ExtraSets<KlineData[]>>(
    () => ({ ...(htfKlines ? { [htfTf]: htfKlines } : {}), ...(btcKlines ? { btc: btcKlines } : {}) }),
    [htfTf, htfKlines, btcKlines],
  );
  const htfBars = useMemo(() => (htfKlines ? toBars(htfKlines) : null), [htfKlines]);
  const trend = useMemo(
    () => (htfActive && htfBars && bars.length
      ? htfTrend(bars, htfBars, htfInd.def, htfInd.params, htfCfg.interval, dataTfMinutes, {
          overlays: true, warmup: htfIndicatorWarmup(htfInd.def, htfInd.params, htfCfg.interval),
        })
      : null),
    [htfActive, htfBars, bars, htfInd, htfCfg.interval, dataTfMinutes],
  );
  /** The filter as the page words it: in the signal banner and in the settings panel */
  const htfStatus: HtfStatus = {
    enabled: htfCfg.enabled,
    label: htfLabel,
    applies: htfActive,
    chartTf: interval,
    loading: htfActive && htf.loading === htfCfg.interval,
    error: htfActive ? htfError : null,
    state: trend && bars.length ? trend.regime[bars.length - 1] : null,
    since: trend && trend.sinceIdx >= 0 ? bars.time[trend.sinceIdx] : null,
  };
  // The filter's own lines (dashed) on the price + a strip showing the allowed side
  const htfOverlays = trend?.overlays;
  const htfPanes = useMemo<PanePlot[]>(() => (trend
    ? [{
        title: `ทิศ ${htfLabel}`,
        series: [{
          kind: "histogram", title: `ทิศ ${htfLabel}`, color: "#94a3b8",
          values: Array.from(trend.regime, (r) => (r === 0 ? null : r)),
          colors: Array.from(trend.regime, (r) => (r === 1 ? "rgba(16,185,129,0.32)" : r === -1 ? "rgba(239,68,68,0.32)" : null)),
        }],
      }]
    : []), [trend, htfLabel]);

  /** The data runs up to the present — the strategy's last state is the signal right now */
  const liveData = !data.stale && (isLatest || (data.source?.kind === "range" && !!data.source.toNow));

  // ─── Single backtest (auto-runs on the worker pool, debounced) ──
  const [single, setSingle] = useState<{ bars: Bars; dataId: number; result: BacktestResult } | null>(null);
  /** Everything one run depends on — a new object whenever any of it changes */
  const job = useMemo(() => ({ bars, dataId: data.dataId, def, params, config, evalBars, sets }), [bars, data.dataId, def, params, config, evalBars, sets]);
  /** The job that finished last, and its error (validation / not enough data) */
  const [settled, setSettled] = useState<{ job: object; error: string | null } | null>(null);

  useEffect(() => {
    if (data.klines.length) getPool().setData(data.klines);
  }, [data.klines]);

  // Must run before the backtest effect below so jobs see the new higher-timeframe bars
  useEffect(() => {
    getPool().setHtf(sets);
  }, [sets]);

  // ─── Before / after: every setup that gave a result, to compare with and go back to ──
  const [history, record] = useReducer(historyReducer, EMPTY_HISTORY);
  /** Raised when other data is chosen by hand: results on it are not comparable with the ones before */
  const [dataEpoch, setDataEpoch] = useState(0);
  const settledRef = useRef<(job: { bars: Bars; def: typeof def; params: Params; config: BacktestConfig }, r: BacktestResult) => void>(() => {});
  useEffect(() => {
    settledRef.current = (j, r) => {
      const src = data.source;
      // Bars of the market shown before are still on screen while another one loads
      const same = src?.kind === "csv" ? true : data.market?.symbol === symbol && data.market.interval === interval;
      if (!src || !same || data.loading || !j.bars.length) return;
      const setup: ChartSetup = { strategyId: j.def.id, params: j.params, config: j.config, interval, source: src };
      record({ type: "settled", market: `${src.kind === "csv" ? src.file : symbol}|${dataEpoch}`, snap: snapshot(setup, r, j.bars) });
    };
  });

  useEffect(() => {
    // nothing to test yet, or waiting for the higher-timeframe bars (or they failed to load)
    if (job.bars.length === 0 || !htfReady) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      getPool()
        .run({ indicatorId: job.def.id, params: job.params, config: job.config, full: true, evalBars: job.evalBars }, ctrl.signal)
        .then((result) => { if (!ctrl.signal.aborted) { setSingle({ bars: job.bars, dataId: job.dataId, result }); setSettled({ job, error: null }); settledRef.current(job, result); } })
        .catch((err) => {
          if (err instanceof AbortedError || ctrl.signal.aborted) return;
          setSingle(null);
          setSettled({ job, error: err instanceof Error ? err.message : String(err) });
        });
    }, 180);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [job, htfReady]);

  // ─── What comes next: the price and the likely date of the next signal, once the test itself is on screen ──
  const [next, setNext] = useState<{ job: typeof job; value: Ahead | null } | null>(null);
  const loadedAt = data.loadedAt?.getTime() ?? null;
  const isBtc = (csvSymbol ?? symbol) === BTC_FILTER.symbol;
  const settledOk = settled?.job === job && settled.error === null;
  useEffect(() => {
    if (!settledOk || !liveData || loadedAt === null) return;
    const ctrl = new AbortController();
    getPool()
      .run({ indicatorId: job.def.id, params: job.params, config: job.config, full: false, evalBars: job.evalBars, ahead: { now: loadedAt, isBtc } }, ctrl.signal)
      .then((r) => { if (!ctrl.signal.aborted) setNext({ job, value: r.ahead ?? null }); })
      .catch((err) => { if (!(err instanceof AbortedError) && !ctrl.signal.aborted) setNext({ job, value: null }); });
    return () => ctrl.abort();
  }, [settledOk, liveData, loadedAt, isBtc, job]);
  // Stays on screen while newer candles are worked out, not when the coin or the strategy is another one
  const ahead = next && next.job.dataId === job.dataId && next.job.def === job.def && next.job.params === job.params && next.job.config === job.config
    ? next.value : undefined;

  const waitingHtf = bars.length > 0 && !htfReady;
  const running = bars.length === 0 ? false : waitingHtf ? !(htfError ?? btcError) : settled?.job !== job;
  const filterError = htfError ?? btcError;
  const runError = waitingHtf ? filterError : settled?.error ?? null;

  // A result only belongs to the bars it was computed on — or to the same bars with newer ones added at the end,
  // where it stays on screen until the new one is ready
  const result = single && (single.bars === bars || (single.dataId === data.dataId && extendsBars(bars, single.bars))) ? single.result : null;

  // ─── Trade picked in the history → shown on the chart ─────
  const [focus, setFocus] = useState<{ trade: Trade; seq: number } | null>(null);
  // Only while it is still one of the current result's trades (an update of the bars makes new trade objects)
  const focusNow = useMemo(() => {
    if (!focus || !result) return null;
    if (result.trades.includes(focus.trade)) return focus;
    const { side, entryTime, entryPrice } = focus.trade;
    const same = result.trades.find((t) => t.entryTime === entryTime && t.side === side && t.entryPrice === entryPrice);
    return same ? { trade: same, seq: focus.seq } : null;
  }, [focus, result]);
  /** Chart toolbar navigation: focus a trade without leaving the chart */
  const focusOnChart = useCallback((trade: Trade) => {
    setFocus((f) => ({ trade, seq: (f?.seq ?? 0) + 1 }));
    setShowTrades(true);
  }, [setShowTrades]);
  const pickTrade = useCallback((trade: Trade) => {
    setFocus((f) => ({ trade, seq: (f?.seq ?? 0) + 1 }));
    setShowTrades(true);
    setStrategyOpen(false);
    // Bring the chart (above the results) into view
    requestAnimationFrame(() => chartRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, [setShowTrades]);

  // ─── Navigation helpers ───────────────────────────────────
  const showResults = useCallback(() => {
    // The results are under the chart — close the settings sheet (phones) first, then scroll once it is laid out
    setStrategyOpen(false);
    requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, []);

  /** Put a CSV file on the chart, following its pair / timeframe without refetching from Binance */
  const { loadCsv } = data;
  const loadFileToChart = useCallback((f: CsvFileInfo) => {
    const sym = f.symbol ?? symbol;
    const tf = f.interval && (INTERVALS as readonly string[]).includes(f.interval) ? (f.interval as Interval) : interval;
    if (sym !== symbol || tf !== interval) {
      csvMarketRef.current = `${sym}|${tf}`;
      setSymbol(sym);
      setInterval(tf);
    }
    loadCsv(f.file);
  }, [symbol, interval, setSymbol, setInterval, loadCsv]);

  /** Saved entry opened from /saved — saving can overwrite it instead of adding a new one */
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);

  // ─── Startup: a setup sent from /saved or the test lab, or the strategy chosen to show first ──
  useEffect(() => {
    let alive = true;
    readStartup().catch(() => null).then((st) => {
      if (!alive) return;
      startupDone();
      const e = st?.setup;
      if (e && !getIndicator(e.indicatorId)) {
        setError(`เปิด “${e.name}” ไม่ได้ — ไม่พบ indicator ${e.indicatorName} ในระบบแล้ว`);
      } else if (e) {
        // A setup may carry only part of this (e.g. just the indicator, to change its settings) — the rest stays as it is
        const tf = e.interval && (INTERVALS as readonly string[]).includes(e.interval) ? e.interval : null;
        const overlays = e.overlays;
        setStrategyId(e.indicatorId);
        if (e.params || overlays) {
          setParamsById((prev) => ({ ...prev, ...Object.fromEntries((overlays ?? []).map((o) => [o.id, o.params])), ...(e.params ? { [e.indicatorId]: e.params } : {}) }));
        }
        // Older saved setups lack the newer options: those are off, whatever the current starting setup says
        if (e.config) setConfig({ ...DEFAULT_CONFIG, ...e.config });
        if (overlays) setOverlayIds(overlays.map((o) => o.id).filter((id) => !!getIndicator(id)));
        if (e.data?.kind === "latest") {
          setLimit(Math.min(MAX_BARS, Math.max(50, Math.round(e.data.limit))));
          setRangeFrom(null);
        } else if (e.data?.kind === "csv") {
          // Loaded right here, so the market effect below must not fetch "latest" on top
          csvMarketRef.current = e.symbol && tf ? `${e.symbol}|${tf}` : "*";
          loadCsv(e.data.file);
        } else if (e.data && e.symbol && tf) {
          csvMarketRef.current = `${e.symbol}|${tf}`;
          loadRange(e.symbol, tf, e.data.start, e.data.toNow ? Date.now() : e.data.end, e.data.toNow);
          if (e.data.toNow) { setRangeFrom(e.data.start); setRangeAuto(false); }
        }
        if (e.symbol) setSymbol(e.symbol);
        if (tf) setInterval(tf);
        if (st?.savedId) setEditing({ id: st.savedId, name: e.name });
      }
      setReady(true);
    });
    return () => { alive = false; };
  }, [setError, setStrategyId, setParamsById, setConfig, setOverlayIds, setLimit, setRangeFrom, setRangeAuto, setSymbol, setInterval, loadCsv, loadRange]);

  // ─── Changing the setup: from the buttons, the settings, the timeframe bar, and back again ──
  /** Another timeframe from the header: the filter moves along, the data follows the usual rules */
  const changeInterval = useCallback((tf: Interval) => {
    const next = filterForTimeframe(normalizeHtf(config.htf), htfBack, INTERVAL_MINUTES[tf]);
    setHtfBack(next.back);
    if (next.htf.interval !== config.htf.interval) setConfig((c) => ({ ...c, htf: next.htf }));
    // Also the one being left: it may have come from a saved setup, not from the list
    if (isOtherInterval(tf)) setOtherInterval(tf);
    else if (isOtherInterval(interval)) setOtherInterval(interval);
    setInterval(tf);
  }, [config.htf, htfBack, interval, setHtfBack, setConfig, setInterval, setOtherInterval]);

  /** `source`: the bars to show it on, when they are not the ones on screen */
  const applyChange = useCallback((c: TryChange) => {
    const id = c.strategyId ?? def.id;
    if (id !== def.id) setStrategyId(id);
    if (c.params) setParamsById((prev) => ({ ...prev, [id]: c.params! }));
    if (c.config) setConfig(c.config);
    const tf = c.interval ?? interval;
    const cur = data.source;
    const src = c.source ?? cur;
    if (tf !== interval) {
      // Turned on together with the new timeframe: it has somewhere to go back to as well
      const h = { ...normalizeHtf(config.htf), ...(c.config?.htf?.enabled ? { enabled: true } : {}) };
      setHtfBack(filterForTimeframe(h, htfBack, INTERVAL_MINUTES[tf]).back);
    } else if (c.config?.htf?.interval === "1w" && config.htf?.interval && config.htf.interval !== "1w") {
      setHtfBack(config.htf.interval); // raised to weekly by a filter button on a daily chart
    }
    const sameData = !src || (src.kind === "latest" ? cur?.kind === "latest" : cur?.kind === src.kind && src.kind === "range" && cur.kind === "range" && cur.start === src.start && !!cur.toNow === !!src.toNow);
    if ((tf === interval && sameData) || !src || src.kind === "csv") return;
    // Loaded right here with its own period — the market effect must not load on top
    if (tf !== interval) { csvMarketRef.current = `${symbol}|${tf}`; setInterval(tf); }
    if (src.kind === "latest") {
      setRangeFrom(null);
      requestedRef.current = `${symbol}|${tf}|${src.limit}`;
      loadLatest(symbol, tf, src.limit);
    } else {
      if (src.toNow && (cur?.kind !== "range" || cur.start !== src.start)) { setRangeFrom(src.start); setRangeAuto(true); }
      loadRange(symbol, tf, src.start, src.toNow ? Date.now() : src.end, src.toNow);
    }
  }, [def.id, interval, data.source, config.htf, htfBack, symbol, setStrategyId, setParamsById, setConfig, setHtfBack, setInterval, setRangeFrom, setRangeAuto, loadLatest, loadRange]);

  const before = history.prev[history.prev.length - 1] ?? null;
  const undo = useCallback(() => {
    if (!before) return;
    record({ type: "undo" });
    applyChange(before);
  }, [before, applyChange]);

  const setMode = useCallback((mode: TradeMode) => {
    const x = withMode(def, params, config, mode);
    applyChange({ params: x.params, config: x.config });
  }, [def, params, config, applyChange]);

  /** The app's new starting setup; the setup in use stays one "back" away */
  const applyDefaults = useCallback(() => {
    const d = getIndicator(CRYPTO_STRATEGY)!;
    setHtfBack(null);
    setRangeAuto(true);
    setRangeFrom(twoYearsAgo());
    applyChange({ strategyId: d.id, params: normalizeParams(d, {}), config: CRYPTO_CONFIG, interval: CRYPTO_INTERVAL, source: { kind: "range", start: twoYearsAgo(), end: 0, toNow: true } });
    setOfferDefaults(false);
  }, [applyChange, setHtfBack, setRangeAuto, setRangeFrom, setOfferDefaults]);
  const onDefaults = onNewDefaults(def.id, params, normalizeParams(def, {}), config, interval);

  /** Grey strip: when the setup before held a position (Short below the line) */
  const beforePanes = useMemo<PanePlot[]>(() => {
    if (!showBefore || !before || !bars.length) return [];
    // 0 (not nothing) while it was out, so the strip keeps its name in view
    const values: number[] = new Array(bars.length).fill(0);
    let k = 0;
    for (let i = 0; i < bars.length; i++) {
      const t = bars.time[i];
      while (k < before.spans.length && before.spans[k].to <= t) k++;
      const s = before.spans[k];
      if (s && s.from <= t) values[i] = s.side === "long" ? 1 : -1;
    }
    const color = "rgba(148,163,184,0.55)";
    return [{ title: "ก่อนปรับถืออยู่", series: [{ kind: "histogram", title: "ก่อนปรับถืออยู่", color, values, colors: values.map((v) => (v ? color : null)) }] }];
  }, [showBefore, before, bars]);
  /** Bars for the panel's timeframe buttons: from the chosen start, also where this timeframe loads less of it */
  const panelSource = useMemo(() => (
    data.source?.kind === "range" && data.source.toNow && rangeFrom !== null ? { ...data.source, start: rangeFrom } : data.source
  ), [data.source, rangeFrom]);
  const tradeMode: TradeMode = result?.engine === "exposure" ? result.direction : config.mode;
  const shownName = styleOf(def.id)?.name ?? def.name;
  const strips = useMemo(() => [...beforePanes, ...htfPanes], [beforePanes, htfPanes]);

  /** Candle still open when it was loaded → when it closes */
  const lastKline = data.klines[data.klines.length - 1];
  const formingUntil = lastKline && data.loadedAt && lastKline.closeTime > data.loadedAt.getTime() ? lastKline.closeTime + 1 : null;

  // ─── Send the current strategy to the trading bot (/trading/Binance) ──
  const [sentPreset, setSentPreset] = useState<{ id: string; key: string } | null>(null);
  const botKey = `${def.id}|${JSON.stringify(params)}|${JSON.stringify(config)}|${csvSymbol ?? symbol}|${interval}`;
  const sendToBot = useCallback(() => {
    const p = makePreset({
      indicatorId: def.id, indicatorName: def.name, params, config,
      symbol: csvSymbol ?? symbol, interval, result, times: bars.time,
    });
    savePreset(p);
    setSentPreset({ id: p.id, key: botKey });
    return p.id;
  }, [def, params, config, csvSymbol, symbol, interval, result, bars.time, botKey]);
  /** One tap from the chart: hand the strategy over and open the page that uses it */
  const sendAndOpen = useCallback((page: "/trading/Binance" | "/alerts") => {
    router.push(`${page}?preset=${encodeURIComponent(sendToBot())}`);
  }, [router, sendToBot]);

  // ─── Save the strategy + its result to the local database (listed on /saved) ──
  const savedData = useMemo<SavedData>(() => {
    const src = data.source;
    if (src?.kind === "range") return { kind: "range", start: src.start, end: src.end, toNow: !!src.toNow };
    if (src?.kind === "csv") return { kind: "csv", file: src.file };
    return { kind: "latest", limit };
  }, [data.source, limit]);
  const saveKey = setupKey({ indicatorId: def.id, params, config, symbol: csvSymbol ?? symbol, interval, data: savedData });
  /** setupKey → id of everything saved, to mark the current setup as saved */
  const [savedKeys, setSavedKeys] = useState<Record<string, string>>({});
  const [justSaved, setJustSaved] = useState<string | null>(null);
  const refreshSaved = useCallback(() => {
    listSaved()
      .then((list) => setSavedKeys(Object.fromEntries(list.map((x) => [setupKey(x), x.id]))))
      .catch(() => { /* no local database — saving reports the error */ });
  }, []);
  useEffect(() => {
    refreshSaved();
    return onSavedChange(refreshSaved);
  }, [refreshSaved]);
  /** `replaceId`: overwrite that saved entry (keeps its name) instead of saving this setup as its own entry */
  const saveStrategy = useCallback(async (replaceId?: string) => {
    if (!result) return;
    try {
      const made = makeSaved({
        indicatorId: def.id, indicatorName: def.name, params, config,
        symbol: csvSymbol ?? symbol, interval, data: savedData,
        overlays: chartIndicators.filter((c) => !c.isStrategy).map((c) => ({ id: c.def.id, params: c.params })),
        result, bars,
      });
      const entry = replaceId ? await replaceSaved(replaceId, made) : await putSaved(made);
      if (replaceId) refreshSaved();
      else setSavedKeys((prev) => ({ ...prev, [saveKey]: entry.id }));
      setJustSaved(saveKey);
    } catch (err) {
      setError(`บันทึกไม่สำเร็จ: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [result, def, params, config, csvSymbol, symbol, interval, savedData, chartIndicators, bars, saveKey, setError, refreshSaved]);
  const savedState = justSaved === saveKey ? "just" as const : savedKeys[saveKey] ? "saved" as const : null;

  // ─── Test lab (/klines/lab): ranking, trend filters, many coins × timeframes ──
  const [labList, setLabList] = useState<number | null>(null);
  /** The chart's data as a lab plan: same coin + timeframe, from the first evaluated bar (or the same CSV file) */
  const chartData = useCallback((): Partial<LabPlan> | null => {
    const src = data.source;
    if (src?.kind === "csv") return { source: "files", files: [src.file] };
    if (!bars.length || !LAB_TFS.includes(interval)) return null;
    const first = bars.time[Math.min(bars.length - 1, result?.startIndex ?? Math.max(0, bars.length - (evalBars ?? bars.length)))];
    return {
      source: "binance", coins: [symbol], tfs: [interval], period: "custom", from: planDate(first),
      to: src?.kind === "range" && !src.toNow ? planDate(src.end) : "",
    };
  }, [data.source, bars, interval, symbol, result, evalBars]);
  /** Open the lab on the chart's data and start right away (a plan the lab cannot mirror opens without running) */
  const runInLab = useCallback((patch: Partial<LabPlan>) => {
    const here = chartData();
    sendToLab({ ...(here ?? { source: "binance", coins: [csvSymbol ?? symbol] }), override: null, ...patch });
    if (here) requestLabRun();
    router.push("/klines/lab");
  }, [chartData, csvSymbol, symbol, router]);
  /** What the ranking tab did: every strategy on the chart's data, best first */
  const rankInLab = useCallback(() => runInLab({ pick: "scope", scope: "all", filterOn: false }), [runInLab]);
  /** Which trend filter × timeframe helps this strategy most */
  const findFilterInLab = useCallback(
    () => runInLab({ pick: "custom", ids: [def.id], filterOn: true, filters: HTF_CHOICES.map((c) => c.id), htfTfs: ["1d", "3d", "1w"] }),
    [runInLab, def.id],
  );
  /** "Test this strategy wider" sheet: several timeframes, a period, more coins */
  const [testOpen, setTestOpen] = useState(false);
  const chartRange = useMemo(() => {
    const here = chartData();
    return here?.source === "binance" && here.from ? { from: here.from, to: here.to ?? "" } : null;
  }, [chartData]);
  /** Hand the plan made in that sheet to the lab (it reads the settings made here); `start` runs it on arrival */
  const testInLab = useCallback((patch: Partial<LabPlan>, start: boolean) => {
    sendToLab(patch);
    if (start) requestLabRun();
    router.push("/klines/lab");
  }, [router]);
  /** This setup on 20 coins as one pot of money: the lab runs it right away */
  const potInLab = useCallback(() => {
    const tf = LAB_TFS.includes(interval) ? interval : CRYPTO_INTERVAL;
    const f = normalizeHtf(config.htf);
    sendToLab({
      source: "binance", coins: WINS_COINS.map((c) => `${c}USDT`), tfs: [tf],
      // Short candles for years would be a very long download on a phone
      period: INTERVAL_MINUTES[tf] >= 240 ? "4y" : INTERVAL_MINUTES[tf] >= 60 ? "2y" : "3m",
      pick: "custom", ids: [def.id], override: null,
      ...(htfApplies(f, INTERVAL_MINUTES[tf]) ? { filterOn: true, filters: [f.indicator], htfTfs: [f.interval] } : { filterOn: false }),
    });
    requestLabRun();
    router.push("/klines/lab");
  }, [interval, config.htf, def.id, router]);
  /** Add this strategy to the lab's own list without leaving the chart — to collect several */
  const addToLab = useCallback(() => {
    sendToLab((cur) => {
      const ids = cur.pick === "custom" ? [...new Set([...cur.ids, def.id])] : [def.id];
      setLabList(ids.length);
      // Only the list changes — the lab's own steps stay as the user left them
      return { pick: "custom", ids, override: null, tuneOn: cur.tuneOn, stopsOn: cur.stopsOn };
    });
  }, [def.id]);

  const lastClose = bars.length ? bars.close[bars.length - 1] : null;
  const changePct = bars.length > 1 ? ((bars.close[bars.length - 1] - bars.close[0]) / bars.close[0]) * 100 : null;

  const busyText = data.loading ? "กำลังโหลดข้อมูล…" : data.updating ? "กำลังอัปเดตแท่งล่าสุด…" : running ? "กำลังทดสอบ…" : null;
  const canSend = !running && !runError && !data.loading;

  /** Strategy settings + shortcuts to the lab — the column beside the chart (desktop) / the sheet (phones) */
  const strategySettings = (
    <>
      {/* The same ranking the lab makes, run on this chart's data */}
      <div className="grid grid-cols-2 gap-2 border-b bg-card p-3 lg:sticky lg:top-0 lg:z-10">
        <button type="button" onClick={() => setTestOpen(true)} title={`ทดสอบ ${def.name} บนหลาย timeframe เลือกระยะเวลา และเพิ่มเหรียญอื่น`}
          className="flex h-12 min-w-0 items-center gap-2 border border-primary/60 px-2.5 text-left hover:bg-muted/50">
          <Flask size={18} className="shrink-0 text-primary" />
          <span className="min-w-0">
            <span className="block truncate text-xs font-medium">ทดสอบหลาย TF / เหรียญ</span>
            <span className="block truncate text-[11px] text-muted-foreground">{def.name}</span>
          </span>
        </button>
        <button type="button" onClick={rankInLab} title="เปิดห้องทดสอบแล้วรันทุกกลยุทธ์บนเหรียญ + timeframe + ช่วงเวลาเดียวกับกราฟนี้"
          className="flex h-12 min-w-0 items-center gap-2 border px-2.5 text-left hover:border-primary hover:bg-muted/50">
          <ListNumbers size={18} className="shrink-0 text-primary" />
          <span className="min-w-0">
            <span className="block truncate text-xs font-medium">จัดอันดับทุกกลยุทธ์</span>
            <span className="block truncate text-[11px] text-muted-foreground">บนข้อมูลกราฟนี้</span>
          </span>
        </button>
      </div>
      <StrategyPanel
        def={def}
        params={params}
        onParam={setParam}
        onResetParams={resetParams}
        onOpenPicker={() => setPicker("strategy")}
        config={config}
        onConfig={setConfig}
        onMode={setMode}
        onToggleHtf={(on) => {
          const next = filterForTimeframe({ ...normalizeHtf(config.htf), enabled: on }, htfBack, dataTfMinutes);
          setHtfBack(next.back);
          setConfig((c) => ({ ...c, htf: next.htf }));
        }}
        btc={btcStatus}
        onUseDefaults={onDefaults ? undefined : applyDefaults}
        result={result}
        running={running || data.loading}
        runError={data.loading ? null : runError}
        warmup={strategyWarmup}
        evalBars={evalBars}
        onShowResults={showResults}
        htf={htfStatus}
        onClearHtf={() => setConfig((c) => ({ ...c, htf: { ...normalizeHtf(c.htf), enabled: false } }))}
        onFindHtf={findFilterInLab}
        onSendToBot={sendToBot}
        sentPresetId={sentPreset?.key === botKey ? sentPreset.id : null}
        onSave={() => void saveStrategy()}
        saved={savedState}
      />
      <section className="space-y-2.5 border-t px-4 py-4">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold"><Flask size={14} /> ทดสอบ {def.name} ให้กว้างขึ้น</h3>
        <p className="text-[11px] leading-snug text-muted-foreground">
          ใช้ค่าที่ตั้งไว้ในหน้านี้ · รันในห้องทดสอบ ผลทุกรอบบันทึกไว้ให้เปิดดูย้อนหลังได้
        </p>
        <button type="button" onClick={() => setTestOpen(true)}
          className="flex h-11 w-full items-center gap-2 bg-primary px-3 text-left text-xs font-medium text-primary-foreground hover:bg-primary/90">
          <Flask size={16} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">ทดสอบหลาย timeframe / ระยะเวลา / เหรียญ</span>
          <CaretRight size={12} className="shrink-0" />
        </button>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          <button type="button" onClick={findFilterInLab} title={`ลองตัวกรองเทรนด์ใหญ่ชุดแนะนำกับ ${def.name}`}
            className="inline-flex min-h-8 items-center gap-1 font-medium text-foreground underline-offset-2 hover:underline">
            <Funnel size={12} /> หาตัวกรองที่ดีสุด
          </button>
          <button type="button" onClick={addToLab} title="สะสม indicator หลายตัวไว้ทดสอบพร้อมกันในห้องทดสอบ"
            className="inline-flex min-h-8 items-center gap-1 font-medium text-foreground underline-offset-2 hover:underline">
            <Plus size={12} /> เพิ่มเข้ารายการทดสอบ
          </button>
          {labList !== null && (
            <span>เพิ่มแล้ว · รายการมี {labList} ตัว · <Link href="/klines/lab" className="font-medium text-foreground underline-offset-2 hover:underline">เปิดห้องทดสอบ</Link></span>
          )}
        </p>
      </section>
    </>
  );

  return (
    <div className="min-h-[calc(100dvh-var(--shell))] bg-background text-foreground">
      <TopBar
        symbol={symbol}
        interval={interval}
        otherInterval={otherInterval}
        onInterval={changeInterval}
        lastClose={lastClose}
        changePct={changePct}
        barCount={evalBars ?? bars.length}
        loading={data.loading || data.updating}
        onOpenData={() => openData()}
        onOpenSymbol={() => setSymOpen("single")}
      />

      {data.error && (
        <div className="mx-auto flex max-w-[1600px] items-start gap-2 border-b border-destructive/30 bg-destructive/5 px-4 py-2 text-xs text-destructive">
          <Warning size={14} className="mt-0.5 shrink-0" />
          <span className="flex-1">{data.error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="ปิด" className="grid size-6 shrink-0 place-items-center"><X size={14} /></button>
        </div>
      )}

      {offerDefaults && !onDefaults && (
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-3 gap-y-2 border-b bg-primary/5 px-4 py-2.5 text-xs">
          <p className="min-w-0 flex-1 basis-60 leading-snug">
            <b>แอปมีชุดเริ่มต้นใหม่</b> ทะลุกรอบบนแล้วตาม · แท่ง 4 ชม. · ซื้ออย่างเดียว · กรองเทรนด์ใหญ่ · ย้อนหลัง 2 ปี
            <span className="text-muted-foreground"> ตอนนี้ยังใช้ค่าเดิมของคุณอยู่</span>
          </p>
          <button type="button" onClick={applyDefaults} className="h-9 shrink-0 rounded-lg bg-primary px-3 font-medium text-primary-foreground hover:bg-primary/90">ใช้ชุดนี้</button>
          <button type="button" onClick={() => setOfferDefaults(false)} className="h-9 shrink-0 rounded-lg border px-3 hover:bg-muted">ใช้ค่าเดิมต่อ</button>
        </div>
      )}

      <main className="mx-auto max-w-[1600px] p-3 lg:grid lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-4 lg:p-4">
        {/* ═══ Chart + results — one column, read top to bottom ═══ */}
        <div className="min-w-0 space-y-3">
          {/* Phones: the timeframes are the first row of the page (the header carries them from `lg` up) */}
          <IntervalBar interval={interval} otherInterval={otherInterval} onInterval={changeInterval} className="lg:hidden" />

          <SignalBanner result={result} busy={busyText} error={data.loading ? null : runError} live={liveData} name={shownName} filter={htfStatus} btc={btcStatus} formingUntil={formingUntil} trades={tradeMode} ahead={{ value: ahead }} />

          <section ref={chartRef} className="scroll-mt-20 overflow-clip rounded-xl border bg-card">
            {/* Chart toolbar */}
            <div className="flex items-center gap-1.5 border-b px-2 py-2">
              {/* Chips scroll on their own so the buttons on the right stay on screen on phones */}
              <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none]">
                <button
                  type="button"
                  onClick={() => setShelfOpen(true)}
                  className="flex h-9 max-w-[44vw] shrink-0 items-center gap-1.5 bg-primary px-2.5 text-xs font-semibold text-primary-foreground sm:max-w-none"
                  title={`เปลี่ยนสไตล์ · ${def.name}`}
                >
                  <Faders size={14} className="shrink-0" /> <span className="truncate">{shownName}</span>
                </button>
                <button type="button" onClick={() => setStrategyOpen(true)}
                  className="flex h-9 shrink-0 items-center gap-1 border px-2.5 text-xs font-medium hover:bg-muted lg:hidden"
                  aria-label="ตั้งค่ากลยุทธ์" title="ตั้งค่ากลยุทธ์ · พารามิเตอร์ ขนาดไม้ Stop loss ตัวกรองเทรนด์">
                  <SlidersHorizontal size={14} /> ตั้งค่า
                </button>
                {chartIndicators.filter((c) => !c.isStrategy).map((c) => (
                  <span key={c.def.id} className="flex h-9 shrink-0 items-center gap-1 border pl-2.5 text-xs">
                    {c.def.name}
                    <button type="button" onClick={() => setOverlayIds((prev) => prev.filter((x) => x !== c.def.id))} className="grid size-8 place-items-center text-muted-foreground hover:text-foreground" aria-label={`เอา ${c.def.name} ออก`}>
                      <X size={12} />
                    </button>
                  </span>
                ))}
                <button type="button" onClick={() => setPicker("overlay")} className="flex h-9 shrink-0 items-center gap-1 border border-dashed px-2.5 text-xs text-muted-foreground hover:text-foreground" aria-label="เพิ่ม Indicator บนกราฟ" title="เพิ่ม Indicator บนกราฟ">
                  <Plus size={13} /><span className="max-sm:hidden">Indicator</span>
                </button>
                <button
                  type="button"
                  aria-expanded={showInfo}
                  onClick={() => setShowInfo((v) => !v)}
                  className={cn("flex h-9 shrink-0 items-center gap-1 border px-2 text-xs transition-colors", showInfo ? "border-primary text-foreground" : "text-muted-foreground hover:text-foreground")}
                  title="ความหมายของ indicator ที่เลือก"
                  aria-label="ความหมายของ indicator ที่เลือก"
                >
                  <Info size={14} /><span className="hidden sm:inline">ความหมาย</span>
                  <CaretDown size={10} className={cn("transition-transform", showInfo && "rotate-180")} />
                </button>
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <TradeNav trades={result?.trades ?? null} current={focusNow?.trade ?? null} onFocus={focusOnChart} className="hidden sm:flex" />
                {/* Phones save from the action row under the chart */}
                <button
                  type="button"
                  onClick={() => void saveStrategy()}
                  disabled={!result || running}
                  className={cn("hidden h-9 shrink-0 items-center gap-1 px-2 text-xs disabled:opacity-40 lg:flex", savedState ? "text-primary" : "text-muted-foreground hover:text-foreground")}
                  title={savedState ? "บันทึกแล้ว — กดเพื่อบันทึกผลล่าสุดทับรายการเดิม" : "บันทึกกลยุทธ์นี้ + ผลทดสอบลงฐานข้อมูลในเครื่อง"}
                  aria-label={savedState ? "บันทึกแล้ว — บันทึกผลล่าสุดทับ" : "บันทึกกลยุทธ์นี้"}
                >
                  <BookmarkSimple size={14} weight={savedState ? "fill" : "regular"} /><span className="hidden xl:inline">{savedState ? "บันทึกแล้ว" : "บันทึก"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowTrades((v) => !v)}
                  className={cn("flex h-9 min-w-9 shrink-0 items-center justify-center gap-1 px-2 text-xs", showTrades ? "text-foreground" : "text-muted-foreground")}
                  title="แสดง/ซ่อนจุดเข้า-ออกของเทรด"
                  aria-label="แสดง/ซ่อนจุดเข้า-ออกของเทรด"
                >
                  {showTrades ? <Eye size={15} /> : <EyeSlash size={15} />}<span className="hidden sm:inline">เทรด</span>
                </button>
              </div>
            </div>

            {/* What the selected indicators mean — the strategy opens first */}
            {showInfo && (
              <IndicatorList
                key={def.id}
                className="max-h-[50vh] overflow-y-auto border-b lg:max-h-[360px]"
                defaultOpen={def.id}
                items={chartIndicators.map((c) => ({ def: c.def, params: c.params, tag: c.isStrategy ? "กลยุทธ์" : "แสดงบนกราฟ" }))}
              />
            )}

            {editing && (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b bg-primary/5 px-3 py-2 text-xs">
                <span className="min-w-0 flex-1 basis-40 truncate">แก้ไข <b>“{editing.name}”</b> จากที่บันทึกไว้ — ปรับค่าแล้วบันทึกทับได้</span>
                <button type="button" disabled={!result || running} onClick={() => void saveStrategy(editing.id)}
                  className="h-8 shrink-0 bg-primary px-2.5 text-xs font-medium text-primary-foreground disabled:opacity-40">บันทึกทับ</button>
                <button type="button" disabled={!result || running} onClick={() => { void saveStrategy(); setEditing(null); }}
                  className="h-8 shrink-0 border px-2.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-40">บันทึกเป็นรายการใหม่</button>
                <button type="button" onClick={() => setEditing(null)} aria-label="เลิกแก้ไข" className="grid size-8 shrink-0 place-items-center text-muted-foreground hover:text-foreground"><X size={13} /></button>
              </div>
            )}

            {savedState === "just" && (
              <p className="flex items-center gap-2 border-b bg-up/5 px-3 py-2 text-xs text-up" role="status">
                <BookmarkSimple size={14} weight="fill" className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">บันทึก {def.name} · {csvSymbol ?? symbol} {interval} แล้ว</span>
                <Link href="/saved" className="inline-flex shrink-0 items-center gap-0.5 font-medium text-foreground underline-offset-2 hover:underline">
                  ดูที่บันทึกไว้ <CaretRight size={11} />
                </Link>
                <button type="button" onClick={() => setJustSaved(null)} aria-label="ปิด" className="grid size-7 shrink-0 place-items-center text-muted-foreground hover:text-foreground"><X size={12} /></button>
              </p>
            )}

            {bars.length > 0 ? (
              <PriceChart bars={bars} indicators={chartIndicators} trades={result?.trades ?? null} showTrades={showTrades} compact={!isDesktop} evalBars={evalBars} extraOverlays={htfOverlays} extraPanes={strips} focus={focusNow} fitKey={String(data.dataId)} />
            ) : (
              <div className="grid h-[320px] place-items-center px-4 text-center text-xs text-muted-foreground lg:h-[460px]">
                {data.loading ? `กำลังโหลด ${symbol} ${interval}…${data.progress ? ` ${data.progress.toLocaleString()} แท่ง` : ""}` : "ยังไม่มีข้อมูล — กดปุ่ม “ข้อมูล” ด้านบน"}
              </div>
            )}

            {/* Phones: entry-signal navigation gets its own full-width row (the toolbar is too narrow) */}
            {bars.length > 0 && (
              <div className="border-t px-2 py-2 sm:hidden">
                <TradeNav trades={result?.trades ?? null} current={focusNow?.trade ?? null} onFocus={focusOnChart} stretch className="w-full" />
              </div>
            )}
          </section>

          <StatsStrip result={result} bars={bars} asOf={loadedAt} dim={running || data.loading} onClick={showResults} />

          <TryPanel
            def={def} params={params} config={config} interval={interval} paramsById={paramsById} htfBack={htfBack}
            symbol={csvSymbol ?? symbol} source={panelSource} klines={data.klines} dataId={data.dataId} tfMinutes={dataTfMinutes} evalBars={evalBars} sets={sets}
            result={result} running={running || data.loading}
            before={before} now={history.cur} steps={history.prev.length} onUndo={undo} onApply={applyChange}
            showBefore={showBefore} onShowBefore={setShowBefore}
            shelfOpen={shelfOpen} onShelf={setShelfOpen}
            onAllIndicators={() => { setShelfOpen(false); setPicker("strategy"); }}
            onSettings={() => setStrategyOpen(true)}
            onPot={potInLab}
            onBtcHold={() => router.push("/klines/lab/btc")}
          />

          {/* Phones: what to do with this strategy (from `lg` up the same actions end the settings column) */}
          <div className="flex gap-2 lg:hidden">
            <button type="button" onClick={() => sendAndOpen("/trading/Binance")} disabled={!canSend}
              className="flex h-12 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-3 text-sm font-bold text-primary-foreground disabled:opacity-50">
              <Robot size={20} className="shrink-0" /> <span className="truncate">ส่งไปบอทเทรด</span>
            </button>
            <button type="button" onClick={() => sendAndOpen("/alerts")} disabled={!canSend}
              className="grid size-12 shrink-0 place-items-center rounded-xl border bg-card disabled:opacity-50"
              aria-label="ให้ server เฝ้ากลยุทธ์นี้แล้วแจ้งเตือน" title="ให้ server เฝ้ากลยุทธ์นี้แล้วแจ้งเตือน">
              <BellRinging size={20} />
            </button>
            <button type="button" onClick={() => void saveStrategy()} disabled={!result || running}
              className={cn("grid size-12 shrink-0 place-items-center rounded-xl border bg-card disabled:opacity-50", savedState && "text-primary")}
              aria-label={savedState ? "บันทึกแล้ว — บันทึกผลล่าสุดทับ" : "บันทึกกลยุทธ์นี้"} title={savedState ? "บันทึกแล้ว — กดเพื่อบันทึกผลล่าสุดทับ" : "บันทึกกลยุทธ์นี้ + ผลทดสอบ"}>
              <BookmarkSimple size={20} weight={savedState ? "fill" : "regular"} />
            </button>
          </div>

          <section ref={resultsRef} className="scroll-mt-20">
            <ResultsPanel result={result} def={def} mode={config.mode} bars={bars} running={running} onPickTrade={pickTrade} picked={focusNow?.trade ?? null} yearly costs={costText(config)} />
          </section>
        </div>

        {/* ═══ Desktop: strategy settings beside the chart ═══ */}
        {isDesktop && (
          <aside className="sticky top-[calc(var(--topbar)+1rem)] hidden max-h-[calc(100dvh-var(--topbar)-2rem)] self-start overflow-y-auto rounded-xl border bg-card lg:block">
            {strategySettings}
          </aside>
        )}
      </main>

      {/* ═══ Phones / tablets: strategy settings in a sheet ═══ */}
      <Sheet open={strategyOpen && !isDesktop} onClose={() => setStrategyOpen(false)} title="ตั้งค่าละเอียด" description="ผลทดสอบคำนวณใหม่ทุกครั้งที่ปรับค่า">
        {strategySettings}
      </Sheet>

      {/* ═══ Sheets ═══ */}
      <IndicatorPicker
        open={picker === "strategy"}
        onClose={() => setPicker(null)}
        title="เลือก Indicator สำหรับกลยุทธ์"
        description="สัญญาณขาขึ้น/ขาลงของ indicator นี้จะใช้เปิด-ปิดสถานะ"
        selected={[def.id]}
        onPick={setStrategyId}
        favorites={favorites}
        onToggleFavorite={toggleFavorite}
      />
      <IndicatorPicker
        open={picker === "overlay"}
        onClose={() => setPicker(null)}
        title="แสดง Indicator เพิ่มบนกราฟ"
        description="เลือกได้หลายตัว — ใช้พารามิเตอร์ที่ปรับไว้ของแต่ละตัว"
        selected={[def.id, ...overlayIds]}
        multi
        plottableOnly
        onPick={(id) => { if (id !== def.id) setOverlayIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])); }}
        favorites={favorites}
        onToggleFavorite={toggleFavorite}
      />
      <SymbolPicker
        key={`symbols-${symOpen ?? "closed"}`}
        open={symOpen !== null}
        onClose={() => setSymOpen(null)}
        symbol={symbol}
        onPick={setSymbol}
        selected={batchCoins}
        onSelected={setBatchCoins}
        startMulti={symOpen === "multi"}
        action={{ label: `ใช้ ${batchCoins.length || ""} เหรียญนี้ทดสอบ ${def.name}`, onClick: () => setTestOpen(true) }}
      />
      <LabTestSheet
        open={testOpen}
        onClose={() => setTestOpen(false)}
        strategyId={def.id}
        name={def.name}
        symbol={csvSymbol ?? symbol}
        chartTf={interval}
        coins={batchCoins}
        onCoins={setBatchCoins}
        onPickCoins={() => setSymOpen("multi")}
        filter={htfCfg.enabled ? { indicator: htfCfg.indicator, interval: htfCfg.interval, label: htfLabel } : null}
        chartRange={chartRange}
        paramsById={paramsById}
        onRun={testInLab}
      />
      <DataSheet
        key={dataOpen ? "open" : "closed"}
        open={dataOpen}
        onClose={() => setDataOpen(false)}
        symbol={symbol}
        interval={interval}
        source={data.source}
        barCount={bars.length}
        firstTime={bars.length ? bars.time[0] : null}
        lastTime={bars.length ? bars.time[bars.length - 1] : null}
        firstPrice={bars.length ? bars.open[0] : null}
        lastPrice={bars.length ? bars.close[bars.length - 1] : null}
        maxBars={MAX_BARS}
        initialTab={dataTab}
        loadedAt={data.loadedAt}
        loading={data.loading}
        progress={data.progress}
        csvFiles={data.csvFiles}
        onLatest={(l) => {
          setLimit(l);
          setRangeFrom(null);
          setDataEpoch((n) => n + 1);
          const total = Math.min(MAX_BARS, l + neededWarmup);
          requestedRef.current = `${symbol}|${interval}|${total}`;
          loadLatest(symbol, interval, total);
        }}
        warmup={neededWarmup}
        onRange={(s, e, toNow) => {
          // Only a range up to now is remembered: opening the page is meant to show the present
          if (toNow) { setRangeFrom(s); setRangeAuto(false); }
          setDataEpoch((n) => n + 1);
          loadRange(symbol, interval, s, e, toNow);
        }}
        storeUse={data.storeUse}
        onCsv={loadFileToChart}
        onCancel={data.cancel}
        onDownload={() => data.downloadCsv(`${symbol}_${interval}`)}
      />
    </div>
  );
}
