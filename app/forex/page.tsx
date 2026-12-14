"use client";

/**
 * Forex — chart, strategy backtest and indicator ranking on currency pairs.
 *
 * Its own page on purpose: the candles come from the forex data provider (lib/forex), the market closes at
 * the weekend, costs are a spread in pips and there is no volume. The indicators, the backtest engine, the
 * chart and the result panels are the same ones /klines uses, fed with forex candles.
 *
 * Every request to the data provider spends a credit of a small daily allowance the forex alerts also live
 * on. So the page works from the candles kept on this device: opening it, changing the pair, the timeframe
 * or a setting costs nothing, and the provider is only asked when a button says so (with its cost).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowsClockwise, BellRinging, Calculator, CaretDown, CircleNotch, CloudArrowDown, Database, HardDrives, ListNumbers, SlidersHorizontal, Warning } from "@phosphor-icons/react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { toBars } from "@/lib/engine/math";
import { htfTrend, normalizeHtf } from "@/lib/engine/htf";
import { getIndicator, htfApplies, htfIndicator, htfIndicatorWarmup, htfWarmupBars, normalizeParams, warmupOf } from "@/lib/engine/registry";
import type { JobOutput, RunJob } from "@/lib/engine/runner";
import { AbortedError, BacktestPool } from "@/lib/engine/worker/pool";
import { DEFAULT_CONFIG, HTF_LABELS, type BacktestConfig, type BacktestResult, type Bars, type HtfFilter, type IndicatorDef, type PanePlot, type Params, type Trade } from "@/lib/engine/types";
import { FX_ALERT_TFS, FX_BASE, FX_HTF, FX_TFS, FX_TF_MINUTES, isFxTf, type FxTf } from "@/lib/forex/bars";
import { pipStats, pipsToFeePct, refPriceOf } from "@/lib/forex/costs";
import { fxUsable } from "@/lib/forex/indicators";
import { FX_PAIRS, fmtFx, fxPair } from "@/lib/forex/pairs";
import type { FxUsage } from "@/lib/forex/twelve";
import type { FxDayUsage } from "@/lib/forex/usage";
import { makePreset } from "@/lib/trading/presets";
import type { Interval } from "@/lib/types/kline";
import { fmtDate, fmtPct, toneClass } from "@/app/klines/lib/format";
import { useLocalState } from "@/app/klines/lib/use-local-state";
import { useMediaQuery } from "@/app/klines/lib/use-media";
import PriceChart, { type ChartIndicator } from "@/app/klines/ui/price-chart";
import { ResultsPanel } from "@/app/klines/ui/results-panel";
import type { HtfStatus } from "@/app/klines/ui/strategy-panel";
import { SignalBanner, StatsStrip } from "@/app/klines/ui/summary";
import { TradeNav } from "@/app/klines/ui/trade-nav";
import { Notice } from "@/app/trading/Binance/ui/parts";
import { FxError, fxAlertsCall, readKey, writeKey } from "./lib/client";
import type { FxSource } from "./lib/plan";
import { useFxData, type FxData, type FxRequest } from "./lib/use-fx-data";
import { FxDataSheet, QuotaMeter } from "./ui/data-sheet";
import { LotCalc, PipsCard, RankSheet } from "./ui/extras";
import { FxNav, MarketClosed, Unlock } from "./ui/fields";
import { FxSettings, type FxCosts } from "./ui/settings";
import { FxIndicatorSheet, PairSheet } from "./ui/sheets";

/** The page's own workers — the pool of /klines is left alone */
let pool: BacktestPool | null = null;
const fxPool = () => (pool ??= new BacktestPool());

const EMPTY_BARS: Bars = toBars([]);
/** "14 Dec 25" */
const fmtDay = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "2-digit" });
const FX_DEFAULT_CONFIG: BacktestConfig = { ...DEFAULT_CONFIG, feesPct: 0, slippagePct: 0 };

/** Everything one backtest run depends on — a new object whenever any of it changes */
interface Job {
  data: FxData | null;
  def: IndicatorDef;
  params: Params;
  config: BacktestConfig;
}

export default function ForexPage() {
  /** null = not read yet · "" = no password on this device */
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setKey(readKey()), 0);
    return () => clearTimeout(t);
  }, []);

  const unlock = (password: string) => {
    setBusy(true);
    setError(null);
    fxAlertsCall(password, "view")
      .then(() => true)
      // Only a refused password keeps the page locked (a server that is not fully set up still serves candles)
      .catch((err) => !(err instanceof FxError && err.status === 401))
      .then((ok) => {
        if (ok) { writeKey(password); setKey(password); } else setError("รหัสผ่านไม่ถูกต้อง");
      })
      .finally(() => setBusy(false));
  };
  const lock = useCallback((message: string) => { writeKey(null); setKey(""); setError(message); }, []);

  if (key) return <Workspace apiKey={key} onRefused={lock} />;
  return (
    <div className="min-h-[calc(100dvh-var(--shell))] bg-background text-foreground">
      <PageHeader className="max-w-3xl" title="Forex" sub="กราฟ · ทดสอบกลยุทธ์ · แจ้งเตือน บนคู่เงิน" />
      <main className="mx-auto max-w-3xl space-y-4 px-3 py-4 lg:px-4">
        {key === "" && <Unlock busy={busy} error={error} onSubmit={unlock} />}
      </main>
    </div>
  );
}

function Workspace({ apiKey, onRefused }: { apiKey: string; onRefused: (message: string) => void }) {
  // ─── Remembered on this device ────────────────────────────
  const [pairId, setPairId] = useLocalState("fx.pair", "EURUSD");
  const [tfRaw, setTf] = useLocalState<FxTf>("fx.tf", "1h");
  const [count, setCount] = useLocalState("fx.count", 2000);
  /** A period instead of the latest `count` candles (`end` null = up to now) */
  const [range, setRange] = useLocalState<{ start: number; end: number | null } | null>("fx.range", null);
  const [strategyId, setStrategyId] = useLocalState("fx.strategy", "supertrend");
  const [paramsById, setParamsById] = useLocalState<Record<string, Params>>("fx.params", {});
  const [config, setConfig] = useLocalState<BacktestConfig>("fx.config", FX_DEFAULT_CONFIG);
  const [costsBy, setCostsBy] = useLocalState<Record<string, FxCosts>>("fx.costs", {});
  // The chart waits for the remembered values instead of first showing the defaults
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), 0);
    return () => clearTimeout(t);
  }, []);

  /** The fetch a button asked for — nothing else makes the page contact the data provider */
  const [request, setRequest] = useState<FxRequest>({ nonce: 0, mode: "fill", sel: "" });
  const [sheet, setSheet] = useState<null | "pair" | "indicator" | "filter" | "settings" | "rank" | "lot" | "data">(null);

  // ─── Today's credits and the watch count: one call that spends no credit ───
  const [usage, setUsage] = useState<FxDayUsage | null>(null);
  const [watching, setWatching] = useState(0);
  const [sync, setSync] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  useEffect(() => {
    let alive = true;
    fxAlertsCall(apiKey, "view")
      .then((r) => { if (alive) { setUsage(r.view.usage); setWatching(r.view.watches.length); } })
      .catch((err) => { if (alive && err instanceof FxError && err.status === 401) onRefused("รหัสผ่านที่เครื่องนี้จำไว้ใช้ไม่ได้แล้ว — ใส่ใหม่"); });
    return () => { alive = false; };
  }, [apiKey, onRefused]);
  const syncUsage = () => {
    setSync({ busy: true, error: null });
    fxAlertsCall<{ usage: FxUsage }>(apiKey, "usage")
      .then((r) => { setUsage(r.view.usage); setSync({ busy: false, error: null }); })
      .catch((err) => setSync({ busy: false, error: err instanceof Error ? err.message : String(err) }));
  };
  const isDesktop = useMediaQuery("(min-width: 1024px)", true);
  const chartRef = useRef<HTMLElement>(null);

  const pair = fxPair(pairId) ?? FX_PAIRS[0];
  const tf: FxTf = isFxTf(tfRaw) ? tfRaw : "1h";
  const tfMin = FX_TF_MINUTES[tf];
  const def = (fxUsable(strategyId) ? getIndicator(strategyId) : undefined) ?? getIndicator("supertrend")!;
  const params = useMemo(() => normalizeParams(def, paramsById[def.id]), [def, paramsById]);
  const costs: FxCosts = costsBy[pair.id] ?? { spread: pair.spread, swapLong: 0, swapShort: 0 };

  // ─── Big-trend filter (kept on what forex candles can provide) ───
  const htfCfg = useMemo<HtfFilter>(() => {
    const f = normalizeHtf(config.htf);
    return { ...f, interval: FX_HTF.includes(f.interval) ? f.interval : "1d", indicator: fxUsable(f.indicator) ? f.indicator : "ema_cross" };
  }, [config.htf]);
  const htfActive = htfApplies(htfCfg, tfMin);
  const filterWant = useMemo(() => (htfActive ? { interval: htfCfg.interval, warmBars: htfWarmupBars(htfCfg) } : null), [htfActive, htfCfg]);

  // ─── Candles (from this device; the provider only on request) ───
  const source = useMemo<FxSource>(() => (range ? { kind: "range", start: range.start, end: range.end } : { kind: "latest", count }), [range, count]);
  const fx = useFxData({ key: ready ? apiKey : "", pair: pair.id, tf, source, filter: filterWant, request, onUsage: setUsage });
  const data = fx.data;
  const info = fx.info;
  const sel = `${pair.id}|${tf}`;
  /** "fill": what the device lacks (its cost is on the button) · "refresh": the newest candles too */
  const fetchData = useCallback((mode: FxRequest["mode"]) => setRequest((r) => ({ nonce: r.nonce + 1, mode, sel })), [sel]);
  const applySource = (next: FxSource, fetch: boolean) => {
    if (next.kind === "latest") { setCount(next.count); setRange(null); } else setRange({ start: next.start, end: next.end });
    if (fetch) fetchData("fill");
  };
  /** The chart runs up to the newest candle (a period with an end does not) */
  const toNow = source.kind === "latest" || source.end === null;
  const refused = fx.error?.status === 401;
  useEffect(() => {
    if (refused) onRefused("รหัสผ่านที่เครื่องนี้จำไว้ใช้ไม่ได้แล้ว — ใส่ใหม่");
  }, [refused, onRefused]);

  const bars = useMemo(() => (data ? toBars(data.klines) : EMPTY_BARS), [data]);
  const refPrice = useMemo(() => refPriceOf(bars.close), [bars]);
  const feePct = pipsToFeePct(costs.spread, pair, refPrice);
  const engineConfig = useMemo<BacktestConfig>(() => ({ ...config, feesPct: feePct, slippagePct: 0, htf: htfCfg }), [config, feePct, htfCfg]);

  // ─── Backtest (own worker pool, debounced) ────────────────
  const job = useMemo<Job>(() => ({ data, def, params, config: engineConfig }), [data, def, params, engineConfig]);
  const [settled, setSettled] = useState<{ job: Job; result: BacktestResult | null; error: string | null } | null>(null);
  const loadedRef = useRef<object | null>(null);
  useEffect(() => {
    if (!job.data || job.data.klines.length === 0) return;
    const p = fxPool();
    if (loadedRef.current !== job.data) {
      p.setData(job.data.klines);
      p.setHtf(job.data.htf);
      loadedRef.current = job.data;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      p.run({ indicatorId: job.def.id, params: job.params, config: job.config, full: true }, ctrl.signal)
        .then((result) => { if (!ctrl.signal.aborted) setSettled({ job, result, error: null }); })
        .catch((err) => {
          if (err instanceof AbortedError || ctrl.signal.aborted) return;
          setSettled({ job, result: null, error: err instanceof Error ? err.message : String(err) });
        });
    }, 160);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [job]);
  const runMany = useCallback(
    (jobs: RunJob[], onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<(JobOutput | Error)[]> => fxPool().runMany(jobs, onProgress, signal),
    [],
  );

  const current = settled?.job === job ? settled : null;
  // A result is only shown on the candles it was computed on (the last one stays, dimmed, while a new run is on)
  const result = settled && settled.job.data === data ? settled.result : null;
  const running = bars.length > 0 && !current;
  const runError = current?.error ?? null;

  // ─── Filter state for the banner, the strip under the chart and the settings ───
  const trend = useMemo(() => {
    const kl = htfActive && data ? data.htf[htfCfg.interval] : null;
    if (!kl?.length || !bars.length) return null;
    const h = htfIndicator(htfCfg);
    return htfTrend(bars, toBars(kl), h.def, h.params, htfCfg.interval, tfMin, { overlays: true, warmup: htfIndicatorWarmup(h.def, h.params, htfCfg.interval) });
  }, [htfActive, data, bars, htfCfg, tfMin]);
  const htfLabel = `${getIndicator(htfCfg.indicator)?.name ?? htfCfg.indicator} ${HTF_LABELS[htfCfg.interval]}`;
  const htfState = trend && bars.length ? trend.regime[bars.length - 1] : null;
  const htfStatus: HtfStatus = {
    enabled: htfCfg.enabled, label: htfLabel, applies: htfActive, chartTf: tf, loading: htfActive && fx.loading, error: null,
    state: htfState, since: trend && trend.sinceIdx >= 0 ? bars.time[trend.sinceIdx] : null,
  };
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

  // ─── Chart ────────────────────────────────────────────────
  const chartIndicators = useMemo<ChartIndicator[]>(() => [{ def, params, isStrategy: true }], [def, params]);
  const [focus, setFocus] = useState<{ trade: Trade; seq: number } | null>(null);
  const focusNow = focus && result?.trades.includes(focus.trade) ? focus : null;
  const focusTrade = useCallback((trade: Trade) => setFocus((f) => ({ trade, seq: (f?.seq ?? 0) + 1 })), []);
  const pickTrade = useCallback((trade: Trade) => {
    focusTrade(trade);
    chartRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [focusTrade]);

  const pips = useMemo(() => pipStats(result?.trades ?? [], pair, costs.spread, costs.swapLong, costs.swapShort), [result, pair, costs.spread, costs.swapLong, costs.swapShort]);
  const n = bars.length;
  const lastClose = n ? bars.close[n - 1] : null;
  // Change over the last trading day's worth of candles
  const dayBars = Math.max(1, Math.round(1440 / tfMin));
  const changePct = n > dayBars ? ((bars.close[n - 1] - bars.close[n - 1 - dayBars]) / bars.close[n - 1 - dayBars]) * 100 : null;

  // ─── Settings actions ─────────────────────────────────────
  const setParam = useCallback((k: string, v: number) => {
    setParamsById((prev) => ({ ...prev, [def.id]: { ...normalizeParams(def, prev[def.id]), [k]: v } }));
  }, [def, setParamsById]);
  const resetParams = useCallback(() => {
    setParamsById((prev) => { const next = { ...prev }; delete next[def.id]; return next; });
  }, [def, setParamsById]);
  const setCosts = useCallback((c: FxCosts) => setCostsBy((prev) => ({ ...prev, [pair.id]: c })), [pair.id, setCostsBy]);

  // ─── Have the server follow this strategy ─────────────────
  // What was sent belongs to one exact strategy: changing anything makes the button available again
  const watchKey = `${pair.id}|${tf}|${def.id}|${JSON.stringify(params)}|${JSON.stringify(engineConfig)}`;
  const [sent, setSent] = useState<{ key: string; busy: boolean; done: boolean; error: string | null } | null>(null);
  const watch = sent?.key === watchKey ? sent : { busy: false, done: false, error: null };
  const canWatch = FX_ALERT_TFS.includes(tf);
  const addWatch = () => {
    const key = watchKey;
    setSent({ key, busy: true, done: false, error: null });
    const preset = makePreset({ indicatorId: def.id, indicatorName: def.name, params, config: engineConfig, symbol: pair.id, interval: tf as Interval, result, times: bars.time });
    fxAlertsCall(apiKey, "watch-add", { preset })
      .then((r) => { setUsage(r.view.usage); setWatching(r.view.watches.length); setSent({ key, busy: false, done: true, error: null }); })
      .catch((err) => setSent({ key, busy: false, done: false, error: err instanceof Error ? err.message : String(err) }));
  };

  const busyText = fx.fetching ? (fx.progress ?? "กำลังดึงข้อมูล…") : fx.loading ? "กำลังอ่านข้อมูลในเครื่อง…" : running ? "กำลังทดสอบ…" : null;
  const baseTf = FX_BASE[tf].tf;
  const fetchLabel = info && info.credits > 0 ? `ประมาณ ${info.credits} ครั้ง` : null;
  const settings = (
    <FxSettings pair={pair} def={def} params={params} onParam={setParam} onResetParams={resetParams} onOpenPicker={() => setSheet("indicator")}
      config={{ ...config, htf: htfCfg }} onConfig={setConfig} costs={costs} onCosts={setCosts} feePct={feePct} refPrice={refPrice}
      warmup={warmupOf(def, params, tfMin)} filter={{ applies: htfActive, loading: htfActive && fx.loading, state: htfState }} onOpenFilterPicker={() => setSheet("filter")} />
  );
  const actions = (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Button variant="outline" size="lg" className="h-11 flex-1" onClick={() => setSheet("rank")} disabled={!n}><ListNumbers size={15} /> จัดอันดับ indicator</Button>
        <Button variant="outline" size="lg" className="h-11 flex-1" onClick={() => setSheet("lot")}><Calculator size={15} /> คำนวณ lot</Button>
      </div>
      <Button size="lg" className="h-11 w-full" onClick={addWatch} disabled={!canWatch || watch.busy || watch.done || !result || running}>
        <BellRinging size={15} weight={watch.done ? "fill" : "regular"} /> {watch.done ? "server เฝ้ากลยุทธ์นี้แล้ว" : watch.busy ? "กำลังเพิ่ม…" : "ให้ server เฝ้าและแจ้งเตือน"}
      </Button>
      {!canWatch && <p className="text-[10px] text-muted-foreground">แจ้งเตือนใช้ได้ที่ timeframe {FX_ALERT_TFS.join(", ")}</p>}
      {watch.error && <p className="text-[11px] text-down">{watch.error}</p>}
      {watch.done && <p className="text-[11px] text-muted-foreground">เพิ่มแล้ว — ดูสถานะและประวัติที่ <Link href="/forex/alerts" className="font-medium text-foreground underline underline-offset-2">แจ้งเตือน Forex</Link></p>}
    </div>
  );

  return (
    <div className="min-h-[calc(100dvh-var(--shell))] bg-background text-foreground">
      <PageHeader
        className="max-w-[1600px]"
        title="Forex"
        sub={lastClose !== null
          ? <>{pair.symbol} <b className="tabular-nums text-foreground">{fmtFx(lastClose, pair)}</b>{changePct !== null && <span className={cn("ml-1.5 tabular-nums", toneClass(changePct))}>{fmtPct(changePct)}</span>}<MarketClosed className="ml-1.5" /></>
          : "กราฟ · ทดสอบกลยุทธ์ · แจ้งเตือน บนคู่เงิน"}
      >
        <FxNav current="chart" alerts={watching} />
      </PageHeader>

      <main className="mx-auto max-w-[1600px] p-3 lg:grid lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-4 lg:p-4">
        <div className="min-w-0 space-y-3">
          {/* What is on the chart: pair · timeframe · how many candles */}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setSheet("pair")} className="flex h-10 shrink-0 items-center gap-1.5 rounded-md border bg-card px-3 text-sm font-semibold hover:bg-muted">
              {pair.symbol} <CaretDown size={13} className="text-muted-foreground" />
            </button>
            <div role="radiogroup" aria-label="timeframe" className="order-last flex min-w-0 basis-full items-center gap-0.5 overflow-x-auto rounded-xl bg-muted p-1 [scrollbar-width:none] sm:order-none sm:flex-1 sm:basis-0">
              {FX_TFS.map((t) => (
                <button key={t} type="button" role="radio" aria-checked={t === tf} onClick={() => setTf(t)}
                  className={cn("h-8 min-w-10 flex-1 rounded-lg px-2 text-xs font-medium transition-colors", t === tf ? "bg-primary font-semibold text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                  {t}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => setSheet("data")} aria-label="ข้อมูลแท่งเทียน" title="ข้อมูลแท่งเทียน · จำนวนแท่ง ช่วงเวลา โควตา"
              className="ml-auto flex h-10 min-w-0 shrink items-center gap-1.5 rounded-md border bg-card px-3 text-xs font-medium hover:bg-muted sm:ml-0 sm:shrink-0">
              <Database size={15} className="shrink-0 text-muted-foreground" />
              <span className="truncate tabular-nums">{source.kind === "latest" ? `${source.count.toLocaleString()} แท่ง` : `${fmtDay(source.start)} → ${source.end === null ? "ตอนนี้" : fmtDay(source.end)}`}</span>
              <CaretDown size={12} className="shrink-0 text-muted-foreground" />
            </button>
          </div>

          {/* Where the candles come from, today's credits, and the only button that spends them */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border bg-card px-3 py-2 text-[11px]">
            <p className="flex min-w-0 flex-1 basis-60 items-start gap-1.5 leading-snug">
              <HardDrives size={13} className="mt-0.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0">
                {fx.fetching ? (fx.progress ?? "กำลังดึงข้อมูลจาก Twelve Data…")
                  : !info ? "กำลังอ่านข้อมูลในเครื่อง…"
                  : info.savedAt === null ? <>ยังไม่มีข้อมูล {pair.symbol} {baseTf} ในเครื่องนี้</>
                  : (
                    <>
                      ใช้ข้อมูลในเครื่อง <span className="text-muted-foreground">· ไม่ใช้โควตา · ดึงล่าสุด {fmtDate(info.savedAt)}</span>
                      {info.lacking && <span className="text-warn"> · ยังไม่ครบตามที่เลือก</span>}
                      {toNow && info.stale && <span className="text-warn"> · มีแท่งใหม่กว่านี้</span>}
                    </>
                  )}
              </span>
            </p>
            <button type="button" onClick={() => setSheet("data")} title="ดูรายละเอียดโควตา" className="-mx-1 rounded px-1 py-1 hover:bg-muted">
              <QuotaMeter usage={usage} />
            </button>
            {info && info.credits > 0 && (info.lacking || info.savedAt === null) ? (
              <Button size="sm" onClick={() => fetchData("fill")} disabled={fx.loading}>
                {fx.fetching ? <CircleNotch size={12} className="animate-spin" /> : <CloudArrowDown size={13} />} ดึงข้อมูล · {fetchLabel}
              </Button>
            ) : (
              <Button variant="outline" size="sm" onClick={() => fetchData(info?.credits ? "fill" : "refresh")} disabled={fx.loading || !info || (!toNow && info.credits === 0)}
                title={toNow ? "ดึงแท่งล่าสุดจาก Twelve Data — ใช้โควตา" : "ช่วงที่เลือกจบในอดีตและมีครบแล้ว"}>
                {fx.fetching ? <CircleNotch size={12} className="animate-spin" /> : <ArrowsClockwise size={13} />} อัปเดต{fetchLabel ? ` · ${fetchLabel}` : ""}
              </Button>
            )}
          </div>

          {fx.error && !refused && (
            <Notice tone={fx.error.limit ? "warn" : "danger"} title="โหลดข้อมูลไม่สำเร็จ">{fx.error.message}</Notice>
          )}

          <SignalBanner result={result} busy={busyText} error={fx.loading ? null : runError} live={toNow && !info?.stale} name={def.name} filter={htfStatus} />

          <section ref={chartRef} className="scroll-mt-20 overflow-clip rounded-xl border bg-card">
            <div className="flex items-center gap-2 border-b px-3 py-2">
              <p className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                {n > 0 ? <>{n.toLocaleString()} แท่ง {tf}{data?.short && <span className="text-warn"> · มีข้อมูลเท่านี้</span>} · แกนเวลา UTC</> : "—"}
              </p>
              <TradeNav trades={result?.trades ?? null} current={focusNow?.trade ?? null} onFocus={focusTrade} className="hidden sm:flex" />
            </div>
            {n > 0 ? (
              <PriceChart bars={bars} indicators={chartIndicators} trades={result?.trades ?? null} showTrades compact={!isDesktop}
                extraOverlays={trend?.overlays} extraPanes={htfPanes} focus={focusNow} priceDigits={pair.digits} />
            ) : (
              <div className="grid h-[320px] place-items-center px-4 text-center lg:h-[460px]">
                {fx.loading || !info ? (
                  <p className="text-xs text-muted-foreground">{fx.fetching ? (fx.progress ?? `กำลังดึง ${pair.symbol} ${tf}…`) : "กำลังอ่านข้อมูลในเครื่อง…"}</p>
                ) : (
                  <div className="max-w-xs space-y-3">
                    <Database size={28} className="mx-auto text-muted-foreground" />
                    <p className="text-sm font-semibold">ยังไม่มีข้อมูล {pair.symbol} {tf} ในเครื่องนี้</p>
                    <p className="text-[11px] leading-relaxed text-muted-foreground">หน้านี้ไม่ดึงข้อมูลเองตอนเปิด เพื่อไม่ให้เสียโควตา — กดดึงเมื่อต้องการดูคู่เงินนี้ ครั้งต่อไปจะใช้ข้อมูลที่เก็บไว้</p>
                    <Button size="lg" className="h-11" onClick={() => fetchData("fill")}>
                      <CloudArrowDown size={15} /> ดึงข้อมูล{fetchLabel ? ` · ${fetchLabel}` : ""}
                    </Button>
                  </div>
                )}
              </div>
            )}
            {n > 0 && (
              <div className="border-t px-2 py-2 sm:hidden">
                <TradeNav trades={result?.trades ?? null} current={focusNow?.trade ?? null} onFocus={focusTrade} stretch className="w-full" />
              </div>
            )}
          </section>

          <StatsStrip result={result} dim={running || fx.loading} onClick={() => document.getElementById("fx-results")?.scrollIntoView({ behavior: "smooth", block: "start" })} />

          {/* Phones: the settings are a sheet; from `lg` up they are the column beside the chart */}
          <div className="space-y-2 lg:hidden">
            <Button variant="outline" size="lg" className="h-11 w-full" onClick={() => setSheet("settings")}><SlidersHorizontal size={15} /> ตั้งค่ากลยุทธ์ · {def.name}</Button>
            {actions}
          </div>

          <section id="fx-results" className="scroll-mt-20 space-y-3">
            <PipsCard stats={pips} hasSwap={costs.swapLong !== 0 || costs.swapShort !== 0} />
            <ResultsPanel result={result} def={def} mode={config.mode} bars={bars} running={running} onPickTrade={pickTrade} picked={focusNow?.trade ?? null} />
          </section>

          <p className="flex gap-1.5 text-[10px] leading-snug text-muted-foreground">
            <Warning size={12} className="mt-px shrink-0" />
            ผลทดสอบคิด spread ตามที่ตั้งไว้ ยังไม่รวม swap และ slippage · ข้อมูลราคาจาก Twelve Data ไม่ใช่ราคาของโบรกเกอร์ใดโดยเฉพาะ · ไม่ใช่คำแนะนำการลงทุน
          </p>
        </div>

        {isDesktop && (
          <aside className="sticky top-[calc(var(--topbar)+1rem)] hidden max-h-[calc(100dvh-var(--topbar)-2rem)] self-start overflow-y-auto rounded-xl border bg-card lg:block">
            {settings}
            <div className="border-t p-4">{actions}</div>
          </aside>
        )}
      </main>

      <Sheet open={sheet === "settings" && !isDesktop} onClose={() => setSheet(null)} title="ตั้งค่ากลยุทธ์" description={`${pair.symbol} ${tf}`}>{settings}</Sheet>
      <PairSheet open={sheet === "pair"} onClose={() => setSheet(null)} selected={pair.id} onPick={setPairId} />
      <FxIndicatorSheet open={sheet === "indicator"} onClose={() => setSheet(isDesktop ? null : "settings")} selected={def.id} onPick={setStrategyId} />
      <FxIndicatorSheet open={sheet === "filter"} onClose={() => setSheet(isDesktop ? null : "settings")} selected={htfCfg.indicator} title="เลือกตัวกรองเทรนด์ใหญ่"
        onPick={(indicator) => setConfig({ ...config, htf: { ...htfCfg, indicator } })} />
      <RankSheet open={sheet === "rank"} onClose={() => setSheet(null)} dataId={data?.id ?? null} config={engineConfig} runMany={runMany} selected={def.id} onPick={setStrategyId} title={`${pair.symbol} ${tf} · ${n.toLocaleString()} แท่ง`} />
      <Sheet open={sheet === "lot"} onClose={() => setSheet(null)} title="คำนวณขนาดไม้ (lot)" description={`${pair.symbol} · บัญชีเป็น USD`}>
        <LotCalc pair={pair} price={lastClose} apiKey={apiKey} onUsage={setUsage} />
      </Sheet>
      <FxDataSheet key={sheet === "data" ? "open" : "closed"} open={sheet === "data"} onClose={() => setSheet(null)} pair={pair} tf={tf} source={source} filter={filterWant}
        barCount={n} firstTime={n ? bars.time[0] : null} lastTime={n ? bars.time[n - 1] : null} info={info} loading={fx.loading}
        usage={usage} usageBusy={sync.busy} usageError={sync.error} onSyncUsage={syncUsage} onApply={applySource}
        onCleared={() => setRequest((r) => ({ ...r }))} />
    </div>
  );
}
