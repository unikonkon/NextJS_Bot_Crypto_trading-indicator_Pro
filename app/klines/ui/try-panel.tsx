"use client";

/**
 * "What if": every change to the strategy as buttons that already show their result on this chart, with the setup
 * before it kept next to the current one and one tap to go back.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUUpLeft, CaretRight, ChartLine, Coins, LockSimple, Question, SlidersHorizontal, SquaresFour, Warning } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import { onGrid, tradeEnds } from "@/lib/engine/backtest";
import { BTC_WARM_DAYS } from "@/lib/engine/btc";
import { normalizeHtf } from "@/lib/engine/htf";
import { directionOf } from "@/lib/engine/indicators/position-machine";
import { BTC_CAUTION, CALM_NOTE, costText, STOP_CAUTION, TUNE_CAUTION, withExtras } from "@/lib/engine/labels";
import { engineOf, getIndicator, htfApplies, htfIndicator, htfWarmupBars, listIndicators, normalizeParams } from "@/lib/engine/registry";
import { BTC_FILTER, HTF_LABELS, REAL_LONG_HOLD, REAL_SLIPPAGE, type BacktestConfig, type BacktestResult, type ExtraSets, type HtfInterval, type IndicatorDef, type Params, type TimeGrid, type TradeMode } from "@/lib/engine/types";
import { INTERVAL_MINUTES, type Interval, type KlineData } from "@/lib/types/kline";
import { bigTrades, type BigTrades } from "../lib/big-trades";
import { coinWins, WINS_PERIOD } from "../lib/coin-wins";
import { fiveYearsAgo } from "../lib/defaults";
import { filterForTimeframe, trendFilter } from "../lib/filter";
import { fmtDays, toneClass } from "../lib/format";
import { guideSetup, type GuidePick } from "../lib/guide";
import { monthsOf } from "../lib/months";
import { dialStep, hasDirection, styleOf, STYLES, withMode } from "../lib/styles";
import { compare, differentPeriod, type Snapshot } from "../lib/try-history";
import type { DataSource } from "../lib/use-kline-data";
import { useHtfSets, type HtfWant } from "../lib/use-htf-data";
import { previewKey, tfKey, toPreview, usePreviews, useTfPreviews, type Preview, type PreviewJob, type TfJob } from "../lib/use-previews";
import { CompareBoard } from "./compare-board";
import { GuideSheet } from "./guide-sheet";
import { StyleIcon } from "./style-icon";
import { StyleShelf } from "./style-shelf";
import { CoinWins, PreviewNumbers, shortPct } from "./try-parts";

/** More bars than this are tested only when asked for */
const AUTO_BARS = 60_000;
const HOUR = 3_600_000;
const TFS: { tf: Interval; label: string }[] = [{ tf: "1h", label: "1 ชม." }, { tf: "4h", label: "4 ชม." }, { tf: "1d", label: "1 วัน" }];
const MODES: { mode: TradeMode; label: string }[] = [{ mode: "long", label: "ซื้ออย่างเดียว" }, { mode: "short", label: "ชอร์ตอย่างเดียว" }, { mode: "both", label: "ทั้งสองทาง" }];
const STOPS = [0, 2, 4, 6];
/** What a result has taken off besides the fee: nothing, the real price, and what a Long on Futures pays to be held */
const COSTS = [
  { id: "fee", label: "ค่าธรรมเนียม", slip: 0, hold: 0 },
  { id: "spot", label: "+ ราคาเลื่อน", slip: REAL_SLIPPAGE, hold: 0 },
  { id: "futures", label: "+ ถือ Futures", slip: REAL_SLIPPAGE, hold: REAL_LONG_HOLD },
];
/** Points of a money line on the board */
const LINE_POINTS = 60;
/** Fewer trades than this say little about a setup */
const FEW_TRADES = 30;

export interface TryChange {
  strategyId?: string;
  params?: Params;
  config?: BacktestConfig;
  interval?: Interval;
  /** Data to load with the new timeframe, so it covers the period the button was tested on */
  source?: DataSource;
}

interface Option {
  id: string;
  label: string;
  hint?: string;
  active: boolean;
  preview: Preview | undefined;
  /** Not tested ahead */
  off?: boolean;
  disabled?: boolean;
  change: TryChange;
}

interface Props {
  def: IndicatorDef;
  params: Params;
  config: BacktestConfig;
  interval: Interval;
  paramsById: Record<string, Params>;
  /** Timeframe the big-trend filter goes back to (see filterForTimeframe) */
  htfBack: HtfInterval | null;
  /** Pair of the bars (its higher-timeframe candles are loaded for the filter) */
  symbol: string;
  source: DataSource | null;
  klines: KlineData[];
  dataId: number;
  tfMinutes: number;
  evalBars?: number;
  /** Filter candles the chart already has */
  sets: ExtraSets<KlineData[]>;
  result: BacktestResult | null;
  running: boolean;
  before: Snapshot | null;
  now: Snapshot | null;
  steps: number;
  onUndo: () => void;
  onApply: (c: TryChange) => void;
  showBefore: boolean;
  onShowBefore: (v: boolean) => void;
  shelfOpen: boolean;
  onShelf: (open: boolean) => void;
  onAllIndicators: () => void;
  onSettings: () => void;
  /** Test this setup on 20 coins as one pot of money (in the lab) */
  onPot: () => void;
  /** Hold a basket of coins only while BTC is above its long average (its own page) */
  onBtcHold: () => void;
}

function Row({ title, hint, children }: { title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5" aria-label={title}>
      <h3 className="flex flex-wrap items-baseline gap-x-2 text-[13px] font-semibold">{title}{hint && <span className="text-xs font-normal text-muted-foreground">{hint}</span>}</h3>
      {children}
    </section>
  );
}

function Options({ list, onPick, className }: { list: Option[]; onPick: (o: Option) => void; className: string }) {
  return (
    <div className={cn("grid gap-1.5", className)}>
      {list.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.active} disabled={o.disabled} title={o.hint} onClick={() => { if (!o.active) onPick(o); }}
          className={cn("min-w-0 rounded-lg border px-1 py-1.5 text-center transition-colors disabled:opacity-50",
            o.active ? "border-primary bg-primary/10 ring-1 ring-primary" : "enabled:hover:border-primary/60 enabled:hover:bg-muted/50")}>
          <span className="mb-0.5 block truncate text-xs font-medium">{o.label}</span>
          {o.disabled ? <span className="block text-[11px] text-muted-foreground">ใช้ไม่ได้</span> : <PreviewNumbers p={o.preview} off={o.off} />}
        </button>
      ))}
    </div>
  );
}

/** The five dial steps with a bar per result: a good setting usually has good neighbours */
function Dial({ list, onPick }: { list: Option[]; onPick: (o: Option) => void }) {
  const max = Math.max(1, ...list.map((o) => Math.abs(o.preview?.ret ?? 0)));
  return (
    <div className="grid grid-cols-5 gap-1.5">
      {list.map((o) => {
        const v = o.preview && !o.preview.error ? o.preview.ret : null;
        return (
          <button key={o.id} type="button" aria-pressed={o.active} aria-label={`${o.hint ?? o.label}`} title={o.hint} onClick={() => { if (!o.active) onPick(o); }}
            className={cn("min-w-0 rounded-lg border px-1 pb-1.5 pt-1 text-center transition-colors",
              o.active ? "border-primary bg-primary/10 ring-1 ring-primary" : "hover:border-primary/60 hover:bg-muted/50")}>
            <span className="mx-auto flex h-8 w-6 items-end justify-center" aria-hidden>
              {v !== null && <span className={cn("block w-full rounded-t-sm", v >= 0 ? "bg-up/70" : "bg-down/70")} style={{ height: `${Math.max(6, (Math.abs(v) / max) * 100)}%` }} />}
            </span>
            <PreviewNumbers p={o.preview} off={o.off} />
          </button>
        );
      })}
    </div>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="text-xs leading-snug text-muted-foreground">{children}</p>;
}

function Locked({ children }: { children: React.ReactNode }) {
  return <p className="flex gap-1.5 rounded-lg border border-dashed px-3 py-2 text-xs leading-snug text-muted-foreground"><LockSimple size={13} className="mt-px shrink-0" />{children}</p>;
}

/** Profits rest on a few trades: what is left without the best one, so nobody picks only some of them */
function BigTradesNote({ b }: { b: BigTrades }) {
  return (
    <div className="flex gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs leading-snug">
      <Coins size={15} className="mt-px shrink-0 text-muted-foreground" />
      <p>
        กำไรมาจากไม้ใหญ่ไม่กี่ไม้: ถ้าพลาดไม้ที่ดีที่สุดไม้เดียว จาก <b className="tabular-nums text-up">{shortPct(b.ret)}</b> จะเหลือ <b className={cn("tabular-nums", toneClass(b.withoutBest))}>{shortPct(b.withoutBest)}</b>
        {b.carry > 1 && <> และถ้าพลาด {b.carry} ไม้ที่ดีที่สุดจาก {b.trades.toLocaleString()} ไม้ จะไม่เหลือกำไรเลย</>}
        <span className="block text-muted-foreground">จึงไม่ควรเลือกเข้าแค่บางไม้ หรือรีบขายไม้ที่กำลังกำไร</span>
      </p>
    </div>
  );
}

/** Before → now, always on screen while the buttons below are used */
function Compare({ before, now, running, steps, onUndo }: { before: Snapshot | null; now: Snapshot | null; running: boolean; steps: number; onUndo: () => void }) {
  const v = before && now ? compare(before, now) : null;
  const cell = (label: string, s: Snapshot | null, dim: boolean) => (
    <div className={cn("min-w-0", dim && "opacity-60")}>
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className={cn("text-lg font-bold leading-tight tabular-nums", s ? (s.ruined ? "text-down" : toneClass(s.ret)) : "text-muted-foreground")}>{s ? (s.ruined ? "เงินหมด" : shortPct(s.ret)) : "—"}</p>
      <p className="text-[11px] tabular-nums tracking-tight text-muted-foreground">{s ? `−${s.dd.toFixed(1)}% · ${s.trades} ไม้` : "ยังไม่ได้ปรับ"}</p>
    </div>
  );
  return (
    <div className="sticky top-16 z-10 -mx-3 border-b bg-card/95 px-3 py-2 backdrop-blur lg:top-[var(--topbar)] lg:-mx-4 lg:px-4">
      <div className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
        {cell("ก่อนปรับ", before, true)}
        {cell("ตอนนี้", now, running)}
        <button type="button" onClick={onUndo} disabled={!steps} className="flex h-11 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium enabled:hover:bg-muted disabled:opacity-40">
          <ArrowUUpLeft size={15} /> ย้อนกลับ{steps > 1 && <span className="tabular-nums text-muted-foreground">{steps}</span>}
        </button>
      </div>
      <p className={cn("mt-1 min-h-4 text-xs leading-snug", v && !running ? (v.tone === "up" ? "text-up" : v.tone === "down" ? "text-down" : "text-foreground") : "text-muted-foreground")} role="status">
        {running ? "กำลังทดสอบ…" : v ? v.text : "แตะปุ่มไหนก็ได้ ผลก่อนปรับจะค้างไว้ให้เทียบ"}
        {v && !running && before && now && differentPeriod(before, now) && <span className="text-muted-foreground"> · เทียบคร่าวๆ เพราะช่วงทดสอบไม่เท่ากัน</span>}
      </p>
    </div>
  );
}

export function TryPanel(props: Props) {
  const { def, params, config, interval, paramsById, htfBack, symbol, source, klines, dataId, tfMinutes, evalBars, sets: pageSets, result, running, before, now, onApply, shelfOpen, onShelf } = props;

  // ─── Work only while the panel (or the shelf) is in sight ──
  const rootRef = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  /** Asked for on a chart with very many bars — for that data only */
  const [forced, setForced] = useState(0);
  const heavy = klines.length > AUTO_BARS && forced !== dataId;
  const [boardOpen, setBoardOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const enabled = (near || shelfOpen || boardOpen) && !heavy && klines.length > 0;

  // ─── The setups behind the buttons ────────────────────────
  const engine = engineOf(def, params);
  const own = engine.kind === "exposure";
  const mode: TradeMode = hasDirection(def) ? directionOf(params) : own ? engine.direction : config.mode;
  const style = styleOf(def.id);
  const step = style ? dialStep(style, params) : null;
  const trend = useMemo(() => trendFilter(config.htf, tfMinutes), [config.htf, tfMinutes]);
  const trendOn = htfApplies(normalizeHtf(config.htf), tfMinutes);
  const btcOn = !!config.btcFilter;

  const setups = useMemo(() => {
    const job = (p: Params, c: BacktestConfig, id = def.id): PreviewJob => ({ indicatorId: id, params: p, config: c });
    const dial = (style?.dial ?? []).map((d) => job({ ...params, ...d }, config));
    const modes = MODES.map((m) => { const x = withMode(def, params, config, m.mode); return job(x.params, x.config); });
    const off = { ...normalizeHtf(config.htf), enabled: false };
    const filter = (htfOn: boolean, btc: boolean) => job(params, withExtras({ ...config, htf: htfOn && trend ? { ...trend, enabled: true } : off }, { btcFilter: btc }));
    const filters = [filter(false, false), filter(true, false), filter(true, true), filter(false, true)];
    const stops = STOPS.map((v) => job(params, { ...config, stopLoss: v ? { kind: "atr", value: v } : { ...config.stopLoss, kind: "none" } }));
    const money = (["full", "calm"] as const).map((sizing) => job(params, withExtras(config, { sizing })));
    const costs = COSTS.map((c) => job(params, withExtras({ ...config, slippagePct: c.slip }, { longHoldPct: c.hold })));
    const styles = STYLES.map((s) => {
      const d = getIndicator(s.id)!;
      const x = withMode(d, normalizeParams(d, paramsById[s.id]), config, mode);
      return job(x.params, x.config, s.id);
    });
    return { dial, modes, filters, stops, money, costs, styles };
  }, [def, params, config, style, trend, mode, paramsById]);

  // ─── Candles the filter buttons need and the chart does not have ──
  const need = useMemo(() => {
    const htf: HtfWant[] = enabled && !running && trend && !pageSets[trend.interval] ? [{ interval: trend.interval, warmBars: htfWarmupBars({ ...trend, enabled: true }) }] : [];
    const btc: HtfWant[] = enabled && !running && !pageSets.btc ? [{ interval: BTC_FILTER.interval, warmBars: BTC_WARM_DAYS }] : [];
    return { htf, btc };
  }, [enabled, running, trend, pageSets]);
  const range = {
    firstTime: klines.length ? klines[0].openTime : null,
    // Whole hours: candles in progress must not ask for the filter's bars again
    lastTime: klines.length ? klines[klines.length - 1].openTime : null,
    ltfMinutes: tfMinutes,
  };
  const more = useHtfSets({ symbol, wants: need.htf, ...range });
  const btc = useHtfSets({ symbol: BTC_FILTER.symbol, wants: need.btc, ...range });
  const trendBars = trend ? pageSets[trend.interval] ?? more.sets[trend.interval] : undefined;
  const btcBars = pageSets.btc ?? btc.sets[BTC_FILTER.interval];
  const trendTf = trend?.interval;
  const sets = useMemo<ExtraSets<KlineData[]>>(
    () => ({ ...(trendTf && trendBars ? { [trendTf]: trendBars } : {}), ...(btcBars ? { btc: btcBars } : {}) }),
    [trendTf, trendBars, btcBars],
  );
  const ready = useCallback((j: PreviewJob) => {
    const f = normalizeHtf(j.config.htf);
    return (!htfApplies(f, tfMinutes) || !!sets[f.interval]) && (!j.config.btcFilter || !!sets.btc);
  }, [sets, tfMinutes]);

  // Nearest things first: the dial and the trade settings, then the other styles
  const jobs = useMemo(() => [...setups.dial, ...(own ? [] : setups.stops), ...setups.filters, ...setups.modes, ...setups.money, ...setups.costs, ...setups.styles], [setups, own]);
  // Every money line is read at the same times, so the lines can be laid over each other
  const firstEval = klines.length ? klines[Math.max(0, klines.length - (evalBars ?? klines.length))].openTime : 0;
  const lastOpen = klines.length ? klines[klines.length - 1].openTime : 0;
  const tfMs = tfMinutes * 60_000;
  const grid = useMemo<TimeGrid | undefined>(
    () => (lastOpen > firstEval ? { start: firstEval, step: (lastOpen + tfMs - firstEval) / LINE_POINTS, n: LINE_POINTS } : undefined),
    [firstEval, lastOpen, tfMs],
  );
  const holdLine = useMemo(() => {
    if (!boardOpen || !grid) return [];
    const part = klines.filter((k) => k.openTime >= grid.start);
    const base = +part[0].close;
    return Array.from(onGrid(part.map((k) => k.openTime), part.map((k) => (+k.close / base - 1) * 100), tfMs, grid));
  }, [boardOpen, grid, klines, tfMs]);
  const previews = usePreviews({ klines, sets, evalBars, grid, token: `${dataId}|${klines.length}|${evalBars ?? ""}`, jobs, ready, enabled: enabled && !running });
  const current = useMemo(() => (result && !running ? toPreview(result, { ends: tradeEnds(result.trades) }) : null), [result, running]);
  const currentKey = previewKey({ indicatorId: def.id, params, config });
  const of = (j: PreviewJob, active: boolean) => (active && current ? current : previews[previewKey(j)]);

  // ─── Other timeframes: tested on the bars that tapping the button loads ──
  const tfSource = useMemo<DataSource | null>(() => {
    if (!source || source.kind === "csv" || !klines.length) return null;
    if (source.kind === "range") return source;
    const first = klines[Math.max(0, klines.length - (evalBars ?? klines.length))].openTime;
    return { kind: "range", start: Math.floor(first / HOUR) * HOUR, end: 0, toNow: true };
  }, [source, klines, evalBars]);
  const lastHour = klines.length ? Math.ceil(klines[klines.length - 1].openTime / HOUR) * HOUR : 0;
  const start = tfSource?.kind === "range" ? tfSource.start : 0;
  const end = tfSource?.kind === "range" && !tfSource.toNow ? tfSource.end : lastHour;
  const tfList = useMemo(() => (TFS.some((t) => t.tf === interval) ? TFS : [{ tf: interval, label: interval }, ...TFS]), [interval]);
  const tfJobs = useMemo<TfJob[]>(() => (!tfSource ? [] : tfList.map(({ tf }) => ({
    indicatorId: def.id, params, symbol, interval: tf,
    config: { ...config, htf: filterForTimeframe(normalizeHtf(config.htf), htfBack, INTERVAL_MINUTES[tf]).htf },
    span: { kind: "range" as const, start, end },
  }))), [tfSource, tfList, def.id, params, symbol, config, htfBack, start, end]);
  const tooLong = (tf: Interval) => (end - start) / (INTERVAL_MINUTES[tf] * 60_000) > AUTO_BARS;
  const tfTodo = useMemo(() => tfJobs.filter((j) => j.interval !== interval && (j.span.kind === "range" ? j.span.end - j.span.start : 0) / (INTERVAL_MINUTES[j.interval] * 60_000) <= AUTO_BARS), [tfJobs, interval]);
  const restDone = jobs.every((j) => !!previews[previewKey(j)] || !ready(j));
  const tfPreviews = useTfPreviews(tfTodo, enabled && !running && restDone);

  // ─── Buttons ──────────────────────────────────────────────
  const change = (j: PreviewJob): TryChange => ({ strategyId: j.indicatorId, params: j.params, config: j.config });
  const option = (j: PreviewJob, id: string, label: string, active: boolean, extra: Partial<Option> = {}): Option => ({
    id, label, active, preview: of(j, active), change: change(j), off: heavy && !active, ...extra,
  });
  const dial = setups.dial.map((j, i) => option(j, String(i), String(i + 1), i === step, { hint: style?.words[i] }));
  const modes = setups.modes.map((j, i) => option(j, MODES[i].mode, MODES[i].label, MODES[i].mode === mode));
  const filterNow = trendOn ? (btcOn ? 2 : 1) : btcOn ? 3 : 0;
  const filters = setups.filters.map((j, i) => option(j, String(i), ["ไม่ใช้", "เทรนด์ใหญ่", "เทรนด์ใหญ่ + BTC", "BTC อย่างเดียว"][i], i === filterNow, { disabled: !trend && (i === 1 || i === 2) }));
  const stopNow = config.stopLoss.kind === "none" || !(config.stopLoss.value > 0) ? 0 : config.stopLoss.kind === "atr" ? STOPS.indexOf(config.stopLoss.value) : -1;
  const stops = setups.stops.map((j, i) => option(j, String(STOPS[i]), STOPS[i] ? `${STOPS[i]} เท่า` : "ไม่ตั้ง", i === stopNow));
  const money = setups.money.map((j, i) => option(j, i ? "calm" : "full", i ? "น้อยลงตอนแกว่งแรง" : "เต็มจำนวน", (config.sizing === "calm") === !!i));
  // A Short pays nothing to be held (it even gets a little on average), so that choice would change nothing
  const costNow = COSTS.findIndex((c) => c.slip === config.slippagePct && c.hold === (config.longHoldPct ?? 0));
  const costs = setups.costs.map((j, i) => option(j, COSTS[i].id, COSTS[i].label, i === costNow)).filter((_, i) => i !== 2 || mode !== "short" || costNow === 2);
  const tfs: Option[] = tfJobs.map((j, i) => {
    const active = j.interval === interval;
    return {
      id: j.interval, label: tfList[i].label, active, off: !active && (heavy || tooLong(j.interval)),
      preview: active ? current ?? undefined : tfPreviews[tfKey(j)],
      change: { interval: j.interval, config: j.config, ...(tfSource ? { source: tfSource } : {}) },
    };
  });
  const pick = (o: Option) => onApply(o.change);
  const stylePreviews = Object.fromEntries(setups.styles.map((j) => [j.indicatorId, previews[previewKey(j)]]));
  const pickStyle = (id: string) => {
    const j = setups.styles.find((x) => x.indicatorId === id);
    if (j && id !== def.id) onApply(change(j));
    onShelf(false);
  };
  const wins = useMemo(() => Object.fromEntries(setups.styles.map((j) => [j.indicatorId, coinWins(j.indicatorId, j.params, j.config, interval)])), [setups.styles, interval]);
  const months = useMemo(() => (shelfOpen
    ? Object.fromEntries(setups.styles.map((j) => [j.indicatorId, j.indicatorId === def.id ? monthsOf(def.id, params, config, interval) : monthsOf(j.indicatorId, j.params, j.config, interval)]))
    : {}), [shelfOpen, setups.styles, def.id, params, config, interval]);
  const applyGuide = (g: GuidePick) => {
    setGuideOpen(false);
    // The period its numbers come from: a daily setup makes only a few trades a year
    onApply({ strategyId: g.style, ...guideSetup(g), interval: g.tf, source: { kind: "range", start: fiveYearsAgo(), end: 0, toNow: true } });
  };
  const winsNow = useMemo(() => coinWins(def.id, params, config, interval), [def.id, params, config, interval]);
  const cardWins = { ...wins, [def.id]: winsNow };
  const styleCards = STYLES.map((s) => ({ s, p: s.id === def.id ? previews[currentKey] ?? current ?? undefined : stylePreviews[s.id] }));
  const days = klines.length ? klines[klines.length - 1].openTime - klines[Math.max(0, klines.length - (evalBars ?? klines.length))].openTime : 0;
  const trendName = trend ? `${htfIndicator(trend).def.name} ${HTF_LABELS[trend.interval]}` : "";
  const big = useMemo(() => (result && !running ? bigTrades(result.totalReturnPct, result.trades) : null), [result, running]);
  const few = !!result && !running && !now?.ruined && result.totalTrades < FEW_TRADES;

  // The chosen style stays in view in its row
  const railRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const rail = railRef.current;
    const el = rail?.querySelector<HTMLElement>("[aria-pressed=true]");
    if (rail && el) rail.scrollTo({ left: el.offsetLeft - rail.clientWidth / 2 + el.clientWidth / 2 });
  }, [def.id]);

  return (
    <div ref={rootRef} className="rounded-xl border bg-card px-3 pb-4 lg:px-4">
      <div className="flex items-center gap-2 pb-1 pt-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">ลองปรับ เห็นผลก่อนกด</h2>
          <p className="text-xs leading-snug text-muted-foreground">เลขบนปุ่มคือกำไรรวม เลขล่างคือช่วงที่ขาดทุนหนักสุดจากยอด</p>
        </div>
        <button type="button" onClick={props.onSettings} className="flex h-9 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium hover:bg-muted lg:hidden"><SlidersHorizontal size={14} /> ละเอียด</button>
      </div>
      <Compare before={before} now={now} running={running} steps={props.steps} onUndo={props.onUndo} />

      <div className="space-y-4 pt-3">
        <button type="button" onClick={() => setGuideOpen(true)} className="flex min-h-12 w-full items-center gap-3 rounded-lg border px-3 py-2 text-left hover:bg-muted/50">
          <Question size={20} className="shrink-0 text-primary" />
          <span className="min-w-0 flex-1 text-xs leading-snug"><b className="block text-[13px]">ตอบ 3 คำถาม แล้วเลือกให้</b><span className="text-muted-foreground">ยังไม่รู้จะเริ่มจากแบบไหน</span></span>
          <CaretRight size={14} className="shrink-0 text-muted-foreground" />
        </button>
        {few && (
          <p className="flex gap-1.5 text-xs leading-snug text-warn"><Warning size={14} className="mt-px shrink-0" />ช่วงนี้มีแค่ {result.totalTrades} ไม้ น้อยไปที่จะเชื่อผลได้ ลองย้อนหลังให้นานขึ้น</p>
        )}
        <div className="flex items-center gap-3 rounded-lg border px-3 py-2">
          <p className="min-w-0 flex-1 text-xs leading-snug">
            {winsNow === null ? <>ค่านี้ยังไม่ได้ทดสอบกับ 20 เหรียญไว้<span className="block text-muted-foreground">กำไรบนเหรียญเดียวอาจเป็นแค่โชค ลองกับหลายเหรียญก่อน</span></>
              : <>ค่านี้กำไร <b className={cn("text-sm tabular-nums", winsNow >= 11 ? "text-up" : winsNow <= 9 ? "text-down" : undefined)}>{winsNow} จาก 20 เหรียญ</b><span className="block text-muted-foreground">ย้อนหลัง {WINS_PERIOD}</span></>}
          </p>
          <button type="button" onClick={props.onPot} className="h-11 shrink-0 rounded-lg border px-3 text-xs font-medium hover:bg-muted">แบ่งเงิน 20 เหรียญ</button>
        </div>
        {big && <BigTradesNote b={big} />}
        {heavy && (
          <div className="flex items-center gap-3 rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1">ข้อมูล {klines.length.toLocaleString()} แท่ง เยอะเกินกว่าจะคำนวณทุกปุ่มไว้ล่วงหน้า</span>
            <button type="button" onClick={() => setForced(dataId)} className="h-9 shrink-0 rounded-lg border px-3 font-medium text-foreground hover:bg-muted">คำนวณให้ดู</button>
          </div>
        )}

        <Row title="สไตล์" hint={style ? style.name : def.name}>
          <div ref={railRef} className="relative -mx-3 flex gap-1.5 overflow-x-auto px-3 pb-1 [scrollbar-width:none] lg:-mx-4 lg:px-4">
            {styleCards.map(({ s, p }) => {
              const active = s.id === def.id;
              return (
                <button key={s.id} type="button" aria-pressed={active} onClick={() => pickStyle(s.id)} title={`เข้า: ${s.enter} · ออก: ${s.leave}`}
                  className={cn("flex w-[124px] shrink-0 flex-col items-center gap-1 rounded-lg border px-2 py-2 text-center transition-colors",
                    active ? "border-primary bg-primary/10 ring-1 ring-primary" : "hover:border-primary/60 hover:bg-muted/50")}>
                  <StyleIcon style={s} className="h-8 w-14" />
                  <span className="line-clamp-2 min-h-8 text-xs font-medium leading-4">{s.name}</span>
                  <PreviewNumbers p={active && current ? current : p} off={heavy && !active} />
                  <CoinWins n={cardWins[s.id] ?? null} />
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button type="button" onClick={() => onShelf(true)} className="flex h-11 items-center justify-center gap-1.5 rounded-lg border text-xs font-medium hover:bg-muted/50"><SquaresFour size={15} /> ดูการ์ดทุกสไตล์</button>
            <button type="button" onClick={() => setBoardOpen(true)} className="flex h-11 items-center justify-center gap-1.5 rounded-lg border text-xs font-medium hover:bg-muted/50"><ChartLine size={15} /> เทียบเส้นเงิน</button>
          </div>
        </Row>

        {style ? (
          <Row title={style.knob} hint={step === null ? "ตั้งเองไว้" : style.words[step]}>
            <Dial list={dial} onPick={pick} />
            <p className="flex justify-between gap-6 text-xs leading-snug text-muted-foreground"><span>◂ {style.low}</span><span className="text-right">{style.high} ▸</span></p>
            <Note>{TUNE_CAUTION}</Note>
          </Row>
        ) : (
          <Locked>
            <span>{def.name} ไม่มีปุ่มปรับแบบง่าย ปรับพารามิเตอร์ได้ในตั้งค่าละเอียด</span>
          </Locked>
        )}

        {tfs.length > 0 && <Row title="แท่งเทียน" hint="แท่งใหญ่ เข้าน้อย เสียค่าธรรมเนียมน้อย"><Options list={tfs} onPick={pick} className={tfs.length > 3 ? "grid-cols-4" : "grid-cols-3"} /></Row>}

        <Row title="ทิศทาง" hint={mode === "long" ? undefined : "ชอร์ตต้องใช้ Futures และเสียได้หมดทั้งก้อน"}>
          {own && !hasDirection(def) ? <Locked>{def.name} กำหนดทิศทางเอง</Locked> : <Options list={modes} onPick={pick} className="grid-cols-3" />}
        </Row>

        <Row title="ตัวกรอง" hint={filterNow === 0 ? "ไม่กรอง เข้าทุกสัญญาณ" : [trendOn ? trendName : null, btcOn ? "BTC เทียบค่าเฉลี่ย 200 วัน" : null].filter(Boolean).join(" · ")}>
          <Options list={filters} onPick={pick} className="grid-cols-2 sm:grid-cols-4" />
          {btcOn && <p className="flex gap-1.5 text-xs leading-snug text-warn"><Warning size={14} className="mt-px shrink-0" /><span>{BTC_CAUTION}</span></p>}
        </Row>

        <Row title="จุดตัดขาดทุน" hint={own ? undefined : stopNow < 0 ? `ตั้งเองไว้ ${config.stopLoss.value}${config.stopLoss.kind === "pct" ? "%" : " เท่าของระยะแกว่ง"}` : "เท่าของระยะแกว่ง (ATR)"}>
          {own ? <Locked>สไตล์นี้มีจุดขายของตัวเองอยู่แล้ว</Locked> : <><Options list={stops} onPick={pick} className="grid-cols-4" /><Note>{STOP_CAUTION}</Note></>}
        </Row>

        <Row title="เงินต่อไม้"><Options list={money} onPick={pick} className="grid-cols-2" /><Note>น้อยลงตอนแกว่งแรง: {CALM_NOTE}</Note></Row>

        <Row title="หักต้นทุน" hint={costText(config)}>
          <Options list={costs} onPick={pick} className={costs.length > 2 ? "grid-cols-3" : "grid-cols-2"} />
          {config.slippagePct === 0
            ? <p className="flex gap-1.5 text-xs leading-snug text-warn"><Warning size={14} className="mt-px shrink-0" /><span>ผลนี้ยังดีกว่าเงินจริง เพราะซื้อขายจริงมักได้ราคาแย่กว่าราคาสัญญาณราว {REAL_SLIPPAGE}% ต่อข้างกับเหรียญใหญ่ เหรียญเล็กมากกว่านี้</span></p>
            : <Note>ถือ Futures: Long จ่ายเฉลี่ยราว {REAL_LONG_HOLD}% ต่อวัน (5 ปี 20 เหรียญ) Spot ไม่ต้องจ่าย ส่วน Short เฉลี่ยเกือบศูนย์ บางช่วงได้รับ บางช่วงจ่าย จึงไม่คิดให้</Note>}
        </Row>

        <button type="button" onClick={props.onBtcHold} className="flex min-h-12 w-full items-center gap-3 rounded-lg border px-3 py-2 text-left hover:bg-muted/50">
          <span className="min-w-0 flex-1 text-xs leading-snug"><b className="block text-[13px]">ถือทั้งชุด เฉพาะตอน BTC ขาขึ้น</b><span className="text-muted-foreground">อีกแนวที่ไม่ใช้สไตล์ ดูแค่ BTC เทียบค่าเฉลี่ย 200 วัน</span></span>
          <CaretRight size={14} className="shrink-0 text-muted-foreground" />
        </button>
        <div className="flex items-center gap-3 border-t pt-3">
          <span className="min-w-0 flex-1 text-xs leading-snug text-muted-foreground">แถบเทาใต้กราฟ: ช่วงที่ค่าก่อนปรับถืออยู่</span>
          <Switch checked={props.showBefore} onChange={props.onShowBefore} aria-label="แสดงแถบเทียบก่อนปรับใต้กราฟ" />
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          ผลย้อนหลัง {fmtDays(days)} หลังหักต้นทุนข้างบน ไม่ได้บอกอนาคต ค่าที่ปุ่มข้างๆ ก็ดีใกล้กัน มักเชื่อได้มากกว่าค่าที่ดีอยู่ปุ่มเดียว
        </p>
      </div>

      <StyleShelf open={shelfOpen} onClose={() => onShelf(false)} current={def.id} currentPreview={previews[currentKey] ?? current} previews={stylePreviews} wins={cardWins} months={months} klines={klines}
        where={`${symbol} · ${interval} · ${fmtDays(days)}`} onPick={pickStyle} onAll={props.onAllIndicators} allCount={listIndicators().length} />
      <CompareBoard open={boardOpen} onClose={() => setBoardOpen(false)} current={def.id} previews={{ ...stylePreviews, ...(style ? { [def.id]: previews[currentKey] } : {}) }} wins={cardWins}
        hold={holdLine} from={firstEval} to={lastOpen + tfMs} where={`${symbol} · ${interval} · ${fmtDays(days)}`} off={heavy} onForce={() => setForced(dataId)}
        onPick={(id) => { pickStyle(id); setBoardOpen(false); }} />
      <GuideSheet open={guideOpen} onClose={() => setGuideOpen(false)} onPick={applyGuide} blocked={source?.kind === "csv" ? "กราฟนี้มาจากไฟล์ CSV เลือกเหรียญจาก Binance ก่อนจึงจะใช้ได้" : null} />
    </div>
  );
}
