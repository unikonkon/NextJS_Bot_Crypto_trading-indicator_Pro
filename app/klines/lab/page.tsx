"use client";

/**
 * Test lab: one plan — coins × timeframes × period (or CSV files) × strategies × trend filters, and optionally the
 * parameter sets and Stop Loss / Take Profit sets to try on them — run in one go.
 * Runs are stored in the local database: they can be stopped, continued later and viewed again.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  BookmarkSimple, CaretDown, CaretRight, ChartLine, Check, CircleNotch, Clock, ClockCounterClockwise, Database, FileCsv, Funnel, GearSix,
  Lightning, ListBullets, Play, Plus, SlidersHorizontal, Stop, Target, Trash, Warning, X,
} from "@phosphor-icons/react";
import type { CsvFileInfo } from "@/app/api/dataShowUI/route";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { HTF_CHOICES, htfBest } from "@/lib/engine/htf";
import { costText, extrasText, STOP_CAUTION, TUNE_CAUTION } from "@/lib/engine/labels";
import { categoriesInUse, getIndicator, listIndicators, normalizeParams, sourcesInUse } from "@/lib/engine/registry";
import {
  CATEGORY_LABELS, HTF_INTERVALS, HTF_LABELS, HTF_MINUTES, SOURCE_LABELS,
  type BacktestConfig, type Category, type HtfInterval, type Params, type Source, type StopRule,
} from "@/lib/engine/types";
import { listSaved, onSavedChange, requestOpenSetup, setupKey } from "@/lib/saved/strategies";
import { makePreset, savePreset, type BotPreset } from "@/lib/trading/presets";
import { INTERVAL_MINUTES, type Interval } from "@/lib/types/kline";
import { setupId } from "../lib/backtest-load";
import { WINS_COINS } from "../lib/coin-wins";
import { CRYPTO_CONFIG, CRYPTO_INTERVAL, CRYPTO_STRATEGY, prepareDefaults } from "../lib/defaults";
import { fmtDate, fmtDays, fmtPct } from "../lib/format";
import { KEEP_BARS_KEY, listStoredBars, MAX_STORED_BARS, type StoredBarsMeta } from "../lib/kline-store";
import { SYMBOL_CATEGORIES } from "../lib/symbols";
import { useLocalState } from "../lib/use-local-state";
import { BacktestView } from "../ui/backtest-view";
import { IndicatorList } from "../ui/indicator-info";
import { IndicatorPicker } from "../ui/indicator-picker";
import { inScope, type RankScope } from "../lib/scope";
import { SymbolPicker } from "../ui/symbol-picker";
import {
  baseOf, datasetLabel, DEFAULT_PLAN, estimateSeconds, LAB_MAX_BARS, LAB_MAX_SET_RUNS, LAB_TFS, NO_TUNING, PERIODS, PLAN_KEY, preparePlan, readSpeed, sizeOf, takeLabRun, usesStore, workOf,
  type LabPlan, type LabSpeed,
} from "./lib/plan";
import { summarize } from "./lib/results";
import { rowSetup, saveRow, setupText, type RowRef } from "./lib/setup";
import { forgetLabRun, getLabServerState, getLabState, resumeLabRun, shapeOfRun, startLabRun, stopLabRun, subscribeLab, type LabProgress } from "./lib/runner";
import { deleteRun, getDatasetRows, getRows, listRuns, type LabRow, type LabRun } from "./lib/store";
import { STOP_KINDS, stopCount, stopGrid, TUNE_DEPTHS, TUNE_SPLIT, tunePlan, usesStops, type TuneDepth } from "./lib/tune";
import { Caution, Chip, filterLabel, fmtCompact, fmtDur, Label, nameOf, Step } from "./ui/parts";
import { ResultsView } from "./ui/results";

const TOP = SYMBOL_CATEGORIES[0].coins.map((c) => `${c}USDT`);
/** The 20 coins the styles were tested on (see lib/coin-wins) */
const POT_COINS = WINS_COINS.map((c) => `${c}USDT`);
/** Most coins the bot trades at once (see use-bot) */
const MAX_BASKET = 20;
const REC_FILTERS = HTF_CHOICES.map((c) => c.id);
/** Timeframes where a recommended filter did best */
const REC_HTF = new Set<HtfInterval>(HTF_CHOICES.map((c) => c.best));
const noSubscribe = () => () => {};

const MODE_LABEL = { long: "Long อย่างเดียว", short: "Short อย่างเดียว", both: "Long + Short" } as const;
const stopText = (label: string, r: StopRule) => `${label} ${r.kind === "none" ? "ปิด" : r.kind === "pct" ? `${r.value}%` : `${r.value}×ATR`}`;
const settingsText = (c: BacktestConfig) =>
  `${MODE_LABEL[c.mode]} · ${stopText("SL", c.stopLoss)} · ${stopText("TP", c.takeProfit)}${c.trailing.kind !== "none" ? ` · ${stopText("Trailing", c.trailing)}` : ""}${extrasText(c).map((x) => ` · ${x}`).join("")} · หัก${costText(c)}`;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Start the stored plan without waiting for the page's state: used when another page asked for a run
 * ("rank every strategy on this chart") — the plan it wrote is in localStorage before this page hydrates.
 */
async function startStoredPlan(): Promise<string> {
  const plan: LabPlan = { ...DEFAULT_PLAN, ...readJson<Partial<LabPlan>>(PLAN_KEY, {}) };
  const csvFiles: CsvFileInfo[] = plan.source === "files"
    ? await fetch("/api/dataShowUI").then((r) => r.json()).then((f: unknown) => (Array.isArray(f) ? (f as CsvFileInfo[]) : [])).catch(() => [])
    : [];
  return startLabRun(plan, {
    favorites: readJson<string[]>("klines.favorites", []),
    params: { ...readJson<Record<string, Params>>("klines.params", {}), ...(plan.override?.params ?? {}) },
    config: plan.override?.config ?? { ...CRYPTO_CONFIG, ...readJson<Partial<BacktestConfig>>("klines.config", {}) },
    csvFiles,
  });
}

/** Whether the indicator's settings differ from its defaults */
function isTuned(id: string, params: Record<string, Params>): boolean {
  const def = getIndicator(id);
  const p = params[id];
  if (!def || !p) return false;
  const n = normalizeParams(def, p);
  return def.params.some((pd) => !pd.locked && n[pd.key] !== pd.default);
}

/** Seconds left of a run, and how far it is (0–1), from the speeds measured on this device */
function progressOf(run: LabRun, progress: LabProgress | null, speed: LabSpeed) {
  let total = 0;
  let left = 0;
  run.datasets.forEach((d, i) => {
    const load = d.file ? 0 : d.bars / speed.load;
    const work = workOf(d.bars, shapeOfRun(run), d.pairs.length) / speed.work;
    total += load + work;
    if (d.status !== "pending") return;
    if (progress && i === progress.index) {
      left += progress.stage === "run"
        ? work * (1 - progress.done / Math.max(1, progress.total))
        : work + load * Math.max(0, 1 - progress.loaded / Math.max(1, d.bars));
    } else left += load + work;
  });
  return { left, ratio: total > 0 ? 1 - left / total : 0 };
}

function runTitle(r: LabRun): string {
  const sets = r.datasets.length;
  const done = r.datasets.filter((d) => d.status === "done").length;
  const what = r.plan.source === "files" ? `${sets} ไฟล์` : `${r.plan.coins.length} เหรียญ × ${r.plan.tfs.length} TF`;
  return `${fmtDate(r.createdAt, true)} · ${what} · ${r.strategies.length} กลยุทธ์ · ${done}/${sets} ชุด`;
}

export default function LabPage() {
  const router = useRouter();
  const mounted = useSyncExternalStore(noSubscribe, () => true, () => false);
  // Before the settings below are read (effects run in this order)
  useEffect(prepareDefaults, []);
  useEffect(preparePlan, []);
  const [plan, setPlan] = useLocalState<LabPlan>(PLAN_KEY, DEFAULT_PLAN);
  // Settings of the chart page — the lab tests every indicator with what is set there
  const [paramsById] = useLocalState<Record<string, Params>>("klines.params", {});
  const [chartConfig] = useLocalState<BacktestConfig>("klines.config", CRYPTO_CONFIG);
  const [favorites, setFavorites] = useLocalState<string[]>("klines.favorites", []);
  const [chartSymbol] = useLocalState("klines.symbol", "BTCUSDT");
  const [chartStrategy] = useLocalState("klines.strategy", CRYPTO_STRATEGY);
  const [chartInterval] = useLocalState<Interval>("klines.interval", CRYPTO_INTERVAL);
  const [keepOn] = useLocalState(KEEP_BARS_KEY, true);
  const lab = useSyncExternalStore(subscribeLab, getLabState, getLabServerState);

  const [open, setOpen] = useState<number | null>(1);
  const [showDefs, setShowDefs] = useState(false);
  const [picker, setPicker] = useState<null | "coins" | "strategies" | "filters">(null);
  const [csvFiles, setCsvFiles] = useState<CsvFileInfo[]>([]);
  const [local, setLocal] = useState<{ stored: StoredBarsMeta[]; runs: LabRun[] }>({ stored: [], runs: [] });
  const [viewId, setViewId] = useState<string | null>(null);
  const [rows, setRows] = useState<{ id: string; map: Map<string, LabRow[]> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** Backtest whose chart + summary is open */
  const [viewing, setViewing] = useState<RowRef | null>(null);
  /** `setupKey` of everything on /saved — to mark the rows that are saved */
  const [savedKeys, setSavedKeys] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState<{ done: number; total: number; label: string } | null>(null);
  const [saveNote, setSaveNote] = useState<{ saved: number; failed: number; first?: string } | null>(null);
  const saveCtrl = useRef<AbortController | null>(null);
  const [now] = useState(() => Date.now());
  const resultsRef = useRef<HTMLDivElement>(null);

  const reload = useCallback(() => {
    void Promise.all([listStoredBars().catch(() => []), listRuns().catch(() => [])]).then(([stored, runs]) => setLocal({ stored, runs }));
  }, []);
  useEffect(() => {
    fetch("/api/dataShowUI").then((r) => r.json()).then((f: unknown) => setCsvFiles(Array.isArray(f) ? (f as CsvFileInfo[]) : [])).catch(() => setCsvFiles([]));
  }, []);
  // Stored bars and the run list change as datasets finish
  const activeStatus = lab.run?.status;
  const finishedCount = lab.finished.length;
  useEffect(() => { reload(); }, [reload, activeStatus, finishedCount]);

  // ─── Plan ─────────────────────────────────────────────────────────────────
  const set = useCallback((patch: Partial<LabPlan>) => setPlan((p) => ({ ...p, ...patch })), [setPlan]);
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const params = useMemo(() => ({ ...paramsById, ...(plan.override?.params ?? {}) }), [paramsById, plan.override]);
  const config = plan.override?.config ?? chartConfig;
  const size = useMemo(
    () => sizeOf(plan, { now, favorites, params, csvFiles, stored: local.stored, keep: keepOn, config }),
    [plan, now, favorites, params, csvFiles, local.stored, keepOn, config],
  );
  // Step 4: the parameter sets every strategy is tried with
  const tuning = useMemo(() => (plan.tuneOn
    ? size.strategies.flatMap((id) => {
        const def = getIndicator(id);
        return def ? [{ id, ...tunePlan(def, normalizeParams(def, params[id]), plan.tuneDepth) }] : [];
      })
    : []), [plan.tuneOn, plan.tuneDepth, size.strategies, params]);
  const tuneSets = tuning.reduce((n, t) => n + t.variants.length, 0);
  const untuned = tuning.filter((t) => t.variants.length < 2).length;
  // Step 5: Stop Loss / Take Profit sets, and the strategies they apply to (the others manage their own exits)
  const stopOn = plan.stopsOn && plan.stopKinds.length > 0;
  const stopSetCount = stopOn ? stopCount(plan.stopKinds, plan.stopDepth, config) : 1;
  const stopStrategies = useMemo(() => size.strategies.filter((id) => usesStops(id, params[id])), [size.strategies, params]);
  const grid = stopGrid(plan.stopDepth);
  const tooBig = size.setRuns > LAB_MAX_SET_RUNS;
  // Re-read after each dataset: the run measures the speeds as it goes
  const speed = useMemo<LabSpeed>(() => (mounted && finishedCount >= 0 ? readSpeed() : { load: 15000, work: 12e6 }), [mounted, finishedCount]);
  const scopes: RankScope[] = ["all", "fav", ...sourcesInUse(), ...categoriesInUse()];
  const scopeLabel = (s: RankScope) =>
    s === "all" ? "ทั้งหมด" : s === "fav" ? "★ โปรด" : s in SOURCE_LABELS ? SOURCE_LABELS[s as Source].split(" · ")[0] : CATEGORY_LABELS[s as Category];
  const scopeCount = (s: RankScope) => listIndicators().filter((d) => inScope(d, s, favorites)).length;
  const period = PERIODS.find((x) => x.id === plan.period);
  const periodText = plan.period === "custom" && size.window
    ? `${fmtDate(size.window.start, true).split(",")[0]} → ${size.window.toNow ? "ปัจจุบัน" : fmtDate(size.window.end, true).split(",")[0]}`
    : period?.label;
  const files = plan.source === "files";
  const cutSets = size.sets.filter((s) => s.cut).length;
  const unstored = size.sets.filter((s) => !s.file && !usesStore(s, true)).length;
  const noFilterSets = plan.filterOn ? size.sets.filter((s) => s.pairs.length === 0).length : 0;
  // Filter × timeframe pairs left out because the filter's own built-in larger-timeframe filter could not add anything there
  const skippedPairs = useMemo(() => {
    if (!plan.filterOn) return 0;
    const ids = plan.filters.filter((id) => !!getIndicator(id));
    return size.sets.reduce((n, s) => {
      const tf = INTERVAL_MINUTES[s.interval as Interval];
      if (!tf || !s.symbol) return n;
      return n + ids.length * plan.htfTfs.filter((t) => HTF_MINUTES[t] > tf).length - s.pairs.length;
    }, 0);
  }, [plan.filterOn, plan.filters, plan.htfTfs, size.sets]);
  const level = size.runs > 100_000 ? "ใหญ่มาก" : size.runs > 20_000 ? "ใหญ่" : size.runs > 2_000 ? "กลาง" : "เล็ก";
  const ready = size.sets.length > 0 && size.strategies.length > 0 && !tooBig;
  const missing = [
    !size.sets.length && (files ? "ไฟล์" : !plan.coins.length ? "เหรียญ" : !plan.tfs.length ? "timeframe" : "ระยะเวลา"),
    !size.strategies.length && "กลยุทธ์",
  ].filter(Boolean).join(" · ");
  const chartName = nameOf(chartStrategy);
  const chartTf: Interval = LAB_TFS.includes(chartInterval) ? chartInterval : "1h";
  const chartLabel = `${baseOf(chartSymbol)} ${chartTf}`;
  const presets: { label: string; hint: string; plan: Partial<LabPlan> }[] = [
    { label: "แบ่งเงิน 20 เหรียญ", hint: `${chartName} · 4h · 2 ปี · รวมเป็นเงินก้อนเดียว`, plan: { source: "binance", coins: POT_COINS, tfs: ["4h"], period: "2y", pick: "custom", ids: [chartStrategy], filterOn: true, filters: ["ema_cross"], htfTfs: ["1d"], ...NO_TUNING } },
    { label: "จัดอันดับทุกกลยุทธ์บนกราฟนี้", hint: `${chartLabel} · ${scopeCount("all")} กลยุทธ์`, plan: { source: "binance", coins: [chartSymbol], tfs: [chartTf], pick: "scope", scope: "all", filterOn: false, ...NO_TUNING } },
    { label: "หาตัวกรองให้กลยุทธ์บนกราฟ", hint: `${chartName} · ${chartLabel} × ตัวกรองแนะนำ`, plan: { source: "binance", coins: [chartSymbol], tfs: [chartTf], pick: "custom", ids: [chartStrategy], filterOn: true, filters: REC_FILTERS, htfTfs: ["1d", "3d", "1w"], ...NO_TUNING } },
    { label: "หาค่าพารามิเตอร์ของกลยุทธ์บนกราฟ", hint: `${chartName} · ${chartLabel} × ชุดค่ารอบที่ตั้งไว้`, plan: { source: "binance", coins: [chartSymbol], tfs: [chartTf], pick: "custom", ids: [chartStrategy], filterOn: false, tuneOn: true, stopsOn: false } },
    { label: "หา SL / TP ของกลยุทธ์บนกราฟ", hint: `${chartName} · ${chartLabel} × ชุด SL / TP`, plan: { source: "binance", coins: [chartSymbol], tfs: [chartTf], pick: "custom", ids: [chartStrategy], filterOn: false, tuneOn: false, stopsOn: true } },
    { label: "หา timeframe ของกลยุทธ์บนกราฟ", hint: `${chartName} × 7 TF`, plan: { source: "binance", coins: [chartSymbol], tfs: ["5m", "15m", "30m", "1h", "2h", "4h", "1d"], pick: "custom", ids: [chartStrategy], filterOn: false, ...NO_TUNING } },
    { label: "จัดอันดับทุกกลยุทธ์ 3 TF", hint: `${baseOf(chartSymbol)} · 1h · 4h · 1d`, plan: { source: "binance", coins: [chartSymbol], tfs: ["1h", "4h", "1d"], pick: "scope", scope: "all", filterOn: false, ...NO_TUNING } },
    { label: "กลยุทธ์บนกราฟ × หลายเหรียญ", hint: "Top 10 × 1h · 4h", plan: { source: "binance", coins: TOP.slice(0, 10), tfs: ["1h", "4h"], pick: "custom", ids: [chartStrategy], filterOn: false, ...NO_TUNING } },
    { label: "จัดเต็ม + ตัวกรอง", hint: "Top 5 × 3 TF × 2 ปี", plan: { source: "binance", coins: TOP.slice(0, 5), tfs: ["15m", "1h", "4h"], period: "2y", pick: "scope", scope: "all", filterOn: true, filters: REC_FILTERS, htfTfs: ["1d", "3d", "1w"], ...NO_TUNING } },
  ];

  // ─── Runs ─────────────────────────────────────────────────────────────────
  const running = lab.run?.status === "running";
  const shownId = viewId ?? lab.run?.id ?? local.runs[0]?.id ?? null;
  const run = useMemo(
    () => (lab.run && lab.run.id === shownId ? lab.run : local.runs.find((r) => r.id === shownId) ?? null),
    [lab.run, local.runs, shownId],
  );
  const runList = useMemo(() => {
    const active = lab.run;
    if (!active) return local.runs;
    return local.runs.some((r) => r.id === active.id) ? local.runs.map((r) => (r.id === active.id ? active : r)) : [active, ...local.runs];
  }, [lab.run, local.runs]);
  const live = running && run?.id === lab.run?.id;
  const runId = run?.id ?? null;
  const doneKeys = useMemo(() => (run ? run.datasets.filter((d) => d.status === "done").map((d) => d.key) : []), [run]);

  // Rows of the shown run: everything at first, then only the datasets that finish
  useEffect(() => {
    if (!runId) return;
    const have = rows?.id === runId ? rows.map : null;
    const need = doneKeys.filter((k) => !have?.has(k));
    if (!need.length) return;
    let alive = true;
    const load = !have || need.length > 3
      ? getRows(runId)
      : Promise.all(need.map((k) => getDatasetRows(runId, k).then((r) => [k, r] as const))).then((got) => {
          const map = new Map(have);
          for (const [k, r] of got) if (r) map.set(k, r);
          return map;
        });
    load
      .then((map) => {
        if (!alive) return;
        // A dataset marked done whose rows are gone must not be asked for again and again
        for (const k of need) if (!map.has(k)) map.set(k, []);
        setRows({ id: runId, map });
      })
      .catch((err) => { if (alive) setError(`อ่านผลจากเครื่องไม่ได้: ${err instanceof Error ? err.message : String(err)}`); });
    return () => { alive = false; };
  }, [runId, doneKeys, rows]);

  const summary = useMemo(() => (run && rows?.id === run.id ? summarize(run, rows.map) : null), [run, rows]);
  const prog = useMemo(() => (run ? progressOf(run, live ? lab.progress : null, speed) : null), [run, live, lab.progress, speed]);
  const leftSets = run ? run.datasets.filter((d) => d.status !== "done").length : 0;
  const failedSets = run ? run.datasets.filter((d) => d.status === "error") : [];
  const interrupted = !!run && !live && run.status !== "done" && leftSets > 0;

  const start = async () => {
    setError(null);
    try {
      const id = await startLabRun(plan, { favorites, params, config, csvFiles });
      setViewId(id);
      requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  // Another page asked for this plan to run right away (e.g. "rank every strategy" on the chart page)
  useEffect(() => {
    if (!takeLabRun()) return;
    startStoredPlan()
      .then((id) => {
        setViewId(id);
        setOpen(null);
        requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  const resume = async () => {
    if (!run) return;
    setError(null);
    try {
      await resumeLabRun(run.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const remove = async () => {
    if (!run) return;
    setConfirmDelete(false);
    await deleteRun(run.id).catch(() => { /* already gone */ });
    forgetLabRun(run.id);
    setViewId(null);
    setRows(null);
    reload();
  };

  // ─── One backtest of the run: view it, save it, open it on the chart page ──
  const refreshSaved = useCallback(() => {
    listSaved().then((list) => setSavedKeys(new Set(list.map((x) => setupKey(x))))).catch(() => { /* no local database — saving reports the error */ });
  }, []);
  useEffect(() => {
    refreshSaved();
    return onSavedChange(refreshSaved);
  }, [refreshSaved]);
  useEffect(() => () => saveCtrl.current?.abort(), []);

  const viewSetup = useMemo(() => (run && viewing ? rowSetup(run, viewing) : null), [run, viewing]);
  /** The stored row of the backtest being viewed (its two parts, when the run looked for settings) */
  const viewRow = useMemo(() => {
    if (!viewing || !run || rows?.id !== run.id) return undefined;
    return rows.map.get(viewing.key)?.find((r) => r.s === viewing.s && r.f === viewing.f && (r.p ?? 0) === (viewing.p ?? 0) && (r.x ?? 0) === (viewing.x ?? 0));
  }, [viewing, run, rows]);
  const isSaved = useCallback((ref: RowRef) => {
    const st = run ? rowSetup(run, ref) : null;
    return !!st && savedKeys.has(st.savedKey);
  }, [run, savedKeys]);

  /** Save backtests of the shown run to /saved: each one is run again in full (trades + equity) and stored */
  const saveRows = useCallback(async (refs: RowRef[]) => {
    if (!run || !refs.length || saveCtrl.current) return;
    const ctrl = new AbortController();
    saveCtrl.current = ctrl;
    setSaveNote(null);
    let saved = 0;
    let failed = 0;
    let first: string | undefined;
    for (let i = 0; i < refs.length && !ctrl.signal.aborted; i++) {
      const st = rowSetup(run, refs[i]);
      setSaving({ done: i, total: refs.length, label: st ? `${st.def.name} · ${st.label}` : "" });
      try {
        await saveRow(run, refs[i], ctrl.signal);
        saved++;
      } catch (err) {
        if (ctrl.signal.aborted) break;
        failed++;
        first ??= err instanceof Error ? err.message : String(err);
      }
    }
    saveCtrl.current = null;
    setSaving(null);
    setSaveNote({ saved, failed, first });
    refreshSaved();
  }, [run, refreshSaved]);

  /** Put one backtest of the run on the chart page, with the settings the run used */
  const openOnChart = (ref: RowRef) => {
    const st = run ? rowSetup(run, ref) : null;
    if (!st) return;
    requestOpenSetup(st.open);
    router.push("/klines");
  };
  /** Hand several coins of one indicator to the bot as a basket, with the result of the whole pot */
  const basketToBot = (refs: RowRef[], pot: { ret: number; dd: number; hold: number }) => {
    const sts = refs.slice(0, MAX_BASKET).flatMap((r) => (run ? rowSetup(run, r) ?? [] : []));
    const got = refs.flatMap((r) => rows?.map.get(r.key)?.find((x) => x.s === r.s && x.f === r.f && !x.p && !x.x) ?? []);
    if (!run?.window || !sts.length || !got.length) return;
    const st = sts[0];
    const trades = got.reduce((n, r) => n + r.n, 0);
    const p: BotPreset = {
      ...makePreset({ indicatorId: st.def.id, indicatorName: st.def.name, params: st.params, config: st.config, symbol: st.symbol, interval: st.interval, result: null, times: [] }),
      coins: sts.map((x) => x.symbol),
      // The pot's own numbers; trades and wins are those of all its coins
      backtest: {
        totalReturnPct: pot.ret, buyAndHoldPct: pot.hold, maxDrawdownPct: pot.dd, totalTrades: trades,
        winRate: trades ? got.reduce((n, r) => n + r.n * r.win, 0) / trades : 0,
        profitFactor: got.reduce((n, r) => n + (Number.isFinite(r.pf) ? r.pf : 0), 0) / got.length,
        from: run.window.start, to: run.window.end, bars: Math.max(...sts.map((x) => x.dataset.loaded?.bars ?? 0)),
      },
    };
    savePreset(p);
    router.push(`/trading/Binance?preset=${encodeURIComponent(p.id)}`);
  };
  /** Open the chart page on this indicator to change its settings */
  const tune = (id: string) => {
    const def = getIndicator(id);
    if (!def) return;
    requestOpenSetup({ indicatorId: id, name: def.name, indicatorName: def.name });
    router.push("/klines");
  };

  return (
    <div className="min-h-[calc(100dvh-var(--shell))] bg-background pb-36 text-foreground lg:pb-6">
      <PageHeader
        className="max-w-[1400px]"
        title="ห้องทดสอบ"
        sub={running
          ? <span className="flex items-center gap-1.5"><CircleNotch size={12} className="shrink-0 animate-spin" /> กำลังรัน — เปิดหน้าอื่นได้ ผลยังรันต่อ</span>
          : "หลายเหรียญ × หลาย timeframe × หลายกลยุทธ์ แล้วจัดอันดับ"}
      />

      {error && (
        <div className="mx-auto flex max-w-[1400px] items-start gap-2 border-b border-destructive/30 bg-destructive/5 px-4 py-2 text-xs text-destructive">
          <Warning size={14} className="mt-0.5 shrink-0" />
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="ปิด"><X size={14} /></button>
        </div>
      )}

      <main className="mx-auto max-w-[1400px] gap-4 px-3 py-4 lg:grid lg:grid-cols-[430px_minmax(0,1fr)] lg:px-4">
        {/* ═══ Plan ═══ */}
        <div className="space-y-3 lg:sticky lg:top-[calc(var(--topbar)+1rem)] lg:max-h-[calc(100dvh-var(--topbar)-2rem)] lg:self-start lg:overflow-y-auto">
          <div className="space-y-1.5">
            <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground"><Lightning size={12} /> เริ่มจากชุดสำเร็จ</p>
            <div className="flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
              {presets.map((ps) => (
                <button key={ps.label} type="button" onClick={() => { set(ps.plan); setOpen(null); }} className="shrink-0 border px-2.5 py-1.5 text-left hover:border-primary">
                  <span className="block text-[11px] font-medium">{ps.label}</span>
                  <span className="block max-w-[220px] truncate text-[10px] text-muted-foreground">{ps.hint}</span>
                </button>
              ))}
            </div>
            <Link href="/klines/lab/btc" className="flex min-h-11 items-center gap-2 border px-2.5 py-1.5 hover:border-primary">
              <span className="min-w-0 flex-1"><span className="block text-[11px] font-medium">ถือทั้งชุดตามเส้น BTC</span><span className="block text-[10px] text-muted-foreground">ถือ 20 เหรียญเฉพาะตอน BTC เหนือค่าเฉลี่ย 200 วัน</span></span>
              <CaretRight size={13} className="shrink-0 text-muted-foreground" />
            </Link>
          </div>

          <Step n={1} title="ข้อมูลที่ใช้ทดสอบ" open={open === 1} onToggle={() => setOpen(open === 1 ? null : 1)}
            summary={files
              ? <><b className="text-foreground">{size.sets.length} ไฟล์ CSV</b>{size.sets.length > 0 && ` (${size.sets.slice(0, 6).map(datasetLabel).join(" · ")}${size.sets.length > 6 ? ` +${size.sets.length - 6}` : ""})`}</>
              : <><b className="text-foreground">{plan.coins.length} เหรียญ</b> ({plan.coins.slice(0, 4).map(baseOf).join(", ") || "—"}{plan.coins.length > 4 && ` +${plan.coins.length - 4}`}) × <b className="text-foreground">{plan.tfs.length} TF</b> ({LAB_TFS.filter((t) => plan.tfs.includes(t)).join(" · ") || "—"}) × <b className="text-foreground">{periodText}</b> = {size.sets.length} ชุดข้อมูล</>}>
            <Segmented<LabPlan["source"]> size="sm" value={plan.source} onChange={(source) => set({ source })}
              options={[{ value: "binance", label: "โหลดจาก Binance" }, { value: "files", label: `ไฟล์ CSV (${csvFiles.length})` }]} />

            {files ? (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-1">
                  <Label>ไฟล์ <span className="text-muted-foreground">{size.sets.length}/{csvFiles.length}</span></Label>
                  <span className="ml-auto flex gap-1">
                    <Chip onClick={() => set({ files: csvFiles.map((f) => f.file) })}>ทั้งหมด</Chip>
                    <Chip onClick={() => set({ files: [] })}>ล้าง</Chip>
                  </span>
                </div>
                {csvFiles.length === 0 && <p className="text-[10px] text-muted-foreground">ไม่พบไฟล์ใน app/getData/data/dataShowUI</p>}
                <div className="max-h-64 divide-y overflow-y-auto border">
                  {csvFiles.map((f) => {
                    const on = plan.files.includes(f.file);
                    return (
                      <button key={f.file} type="button" role="checkbox" aria-checked={on} onClick={() => set({ files: toggle(plan.files, f.file) })}
                        className="flex w-full items-center gap-2.5 px-2.5 py-1.5 text-left hover:bg-muted/50">
                        <span className={cn("grid size-4 shrink-0 place-items-center rounded-[4px] border", on ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/50")}>
                          {on && <Check size={11} weight="bold" />}
                        </span>
                        <FileCsv size={15} className="shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate text-[11px] font-medium">{f.symbol ? `${baseOf(f.symbol)} ${f.interval ?? ""}` : f.file}</span>
                        <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">{f.bars.toLocaleString()} แท่ง · {fmtDays(f.to - f.from)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label>เหรียญ <span className="text-muted-foreground">{plan.coins.length} เหรียญ</span></Label>
                  <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
                    {plan.coins.map((c) => (
                      <span key={c} className="inline-flex h-7 items-center border bg-background pl-2 text-[11px] font-medium">
                        {baseOf(c)}
                        <button type="button" aria-label={`เอา ${baseOf(c)} ออก`} onClick={() => set({ coins: plan.coins.filter((x) => x !== c) })}
                          className="grid h-7 w-6 place-items-center text-muted-foreground hover:text-foreground"><X size={10} /></button>
                      </span>
                    ))}
                    {plan.coins.length === 0 && <span className="text-[10px] text-warn">ยังไม่ได้เลือกเหรียญ</span>}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <Chip dashed onClick={() => setPicker("coins")}><Plus size={11} /> เลือกเหรียญ…</Chip>
                    <Chip onClick={() => set({ coins: [chartSymbol] })}>บนกราฟ ({baseOf(chartSymbol)})</Chip>
                    {[5, 10, 20].map((n) => <Chip key={n} onClick={() => set({ coins: TOP.slice(0, n) })}>Top {n}</Chip>)}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label>Timeframe ของแท่งเทียน <span className="text-muted-foreground">{plan.tfs.length} ค่า</span></Label>
                  <div className="grid grid-cols-7 gap-1">
                    {LAB_TFS.map((tf) => (
                      <button key={tf} type="button" aria-pressed={plan.tfs.includes(tf)} onClick={() => set({ tfs: toggle(plan.tfs, tf) })}
                        className={cn("h-8 border text-[11px] font-medium tabular-nums transition-colors",
                          plan.tfs.includes(tf) ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>{tf}</button>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <Chip onClick={() => set({ tfs: ["5m", "15m", "1h"] })}>สั้น 5m·15m·1h</Chip>
                    <Chip onClick={() => set({ tfs: ["1h", "4h", "1d"] })}>กลาง 1h·4h·1d</Chip>
                    <Chip onClick={() => set({ tfs: [...LAB_TFS] })}>ทั้งหมด</Chip>
                    <Chip onClick={() => set({ tfs: [] })}>ล้าง</Chip>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label>ระยะเวลา <span className="text-muted-foreground">{plan.period === "custom" ? "ช่วงวันที่" : "ย้อนหลังถึงปัจจุบัน"}</span></Label>
                  <div className="flex flex-wrap gap-1">
                    {PERIODS.map((x) => <Chip key={x.id} on={plan.period === x.id} onClick={() => set({ period: x.id })}>{x.label}</Chip>)}
                  </div>
                  {plan.period === "custom" && (
                    <div className="grid grid-cols-2 gap-2">
                      {(["from", "to"] as const).map((k) => (
                        <label key={k} className="space-y-1">
                          <span className="text-[10px] text-muted-foreground">{k === "from" ? "ตั้งแต่" : "ถึง (เว้นว่าง = ปัจจุบัน)"}</span>
                          <input type="date" value={plan[k]} onChange={(e) => set({ [k]: e.target.value })}
                            className="h-9 w-full border bg-background px-2 text-[11px] outline-none focus:border-ring" />
                        </label>
                      ))}
                    </div>
                  )}
                  {plan.period === "custom" && !size.window && <p className="text-[10px] text-warn">ใส่วันที่เริ่มต้น (ก่อนวันสิ้นสุด)</p>}
                </div>
              </>
            )}

            {mounted && size.sets.length > 0 && (
              <div className="space-y-1 border-l-2 border-primary/50 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
                <p className="flex items-start gap-1 tabular-nums"><Database size={12} className="mt-px shrink-0" />
                  <span>รวม {fmtCompact(size.bars)} แท่ง{!files && <> · ในเครื่องมีแล้ว {fmtCompact(size.bars - size.toLoad)} · ต้องโหลดเพิ่ม {fmtCompact(size.toLoad)} แท่ง</>}</span></p>
                {!files && <p className="tabular-nums">ต่อเหรียญ: {LAB_TFS.filter((t) => plan.tfs.includes(t)).map((tf) => `${tf} ${fmtCompact(size.sets.find((s) => s.interval === tf)?.bars ?? 0)}`).join(" · ")}</p>}
                {!files && (keepOn
                  ? <p>แท่งที่โหลดแล้วเก็บไว้ในเครื่อง รอบหน้าโหลดเฉพาะแท่งใหม่ · เหรียญที่เข้าตลาดทีหลังใช้ข้อมูลเท่าที่มี</p>
                  : <p className="text-warn">ปิดการเก็บแท่งเทียนไว้ในเครื่องอยู่ — ทุกรอบจะโหลดใหม่ทั้งหมด (เปิดได้ที่หน้า “ที่บันทึกไว้”)</p>)}
                {unstored > 0 && keepOn && <p className="text-warn">{unstored} ชุดยาวเกิน {MAX_STORED_BARS.toLocaleString()} แท่ง — โหลดเฉพาะรอบนี้ ไม่เก็บลงเครื่อง</p>}
                {cutSets > 0 && <p className="text-warn">{cutSets} ชุดยาวเกิน {LAB_MAX_BARS.toLocaleString()} แท่ง — ใช้ {LAB_MAX_BARS.toLocaleString()} แท่งล่าสุด (หน่วยความจำของเบราว์เซอร์)</p>}
              </div>
            )}
          </Step>

          <Step n={2} title="กลยุทธ์ที่จะทดสอบ" open={open === 2} onToggle={() => setOpen(open === 2 ? null : 2)}
            summary={<><b className="text-foreground">{size.strategies.length} กลยุทธ์</b> · {plan.pick === "custom"
              ? (size.strategies.slice(0, 2).map(nameOf).join(", ") || "ยังไม่ได้เลือก") + (size.strategies.length > 2 ? ` +${size.strategies.length - 2}` : "")
              : `กลุ่ม${scopeLabel(plan.scope)}`}</>}>
            <Segmented<LabPlan["pick"]> size="sm" value={plan.pick} onChange={(pick) => set({ pick })}
              options={[{ value: "scope", label: "ทั้งกลุ่ม (จัดอันดับ)" }, { value: "custom", label: `เลือกเอง${plan.ids.length ? ` (${plan.ids.length})` : ""}` }]} />
            {plan.pick === "scope" ? (
              <div className="flex flex-wrap gap-1.5">
                {scopes.map((s) => (
                  <Chip key={s} on={plan.scope === s} disabled={scopeCount(s) === 0} onClick={() => set({ scope: s })}>{scopeLabel(s)} <span className="opacity-60">{scopeCount(s)}</span></Chip>
                ))}
              </div>
            ) : (
              <div className="space-y-1.5">
                {size.strategies.length > 0 ? (
                  <ul className="max-h-56 divide-y overflow-y-auto border">
                    {size.strategies.map((id) => (
                      <li key={id} className="flex items-center gap-1 pl-2.5">
                        <span className="min-w-0 flex-1 truncate text-[11px] font-medium">{nameOf(id)}</span>
                        {isTuned(id, params) && <span className="shrink-0 bg-warn/15 px-1 text-[9px] font-medium text-warn">ปรับค่าแล้ว</span>}
                        <button type="button" onClick={() => tune(id)} title="ตั้งค่า indicator นี้ที่หน้ากราฟ" aria-label={`ตั้งค่า ${nameOf(id)}`}
                          className="grid size-8 shrink-0 place-items-center text-muted-foreground hover:text-foreground"><GearSix size={13} /></button>
                        <button type="button" onClick={() => set({ ids: plan.ids.filter((x) => x !== id) })} aria-label={`เอา ${nameOf(id)} ออก`}
                          className="grid size-8 shrink-0 place-items-center text-muted-foreground hover:text-foreground"><X size={12} /></button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[10px] text-warn">ยังไม่ได้เลือก indicator</p>
                )}
                <div className="flex flex-wrap gap-1">
                  <Chip dashed onClick={() => setPicker("strategies")}><Plus size={11} /> เลือก indicator…</Chip>
                  <Chip onClick={() => set({ ids: [chartStrategy] })}><ChartLine size={12} /> บนกราฟ: {chartName}</Chip>
                  {favorites.length > 0 && <Chip onClick={() => set({ ids: favorites.filter((id) => !!getIndicator(id)) })}>★ โปรด {favorites.length}</Chip>}
                  {plan.ids.length > 0 && <Chip onClick={() => set({ ids: [] })}>ล้าง</Chip>}
                </div>
              </div>
            )}
            {/* Which strategies those are, each with its explanation */}
            <div className={cn("border", showDefs && "border-primary/50")}>
              <button type="button" aria-expanded={showDefs} onClick={() => setShowDefs((v) => !v)} disabled={size.strategies.length === 0}
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-[11px] font-medium hover:bg-muted/50 disabled:opacity-40">
                <ListBullets size={14} className="shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">ดูความหมายของกลยุทธ์ทั้ง {size.strategies.length} ตัว</span>
                <CaretDown size={12} className={cn("shrink-0 text-muted-foreground transition-transform", showDefs && "rotate-180")} />
              </button>
              {showDefs && (
                <>
                  <p className="border-t px-3 py-1.5 text-[10px] text-muted-foreground">แตะชื่อเพื่อดูว่ากลยุทธ์นั้นซื้อ-ขายเมื่อไร</p>
                  <IndicatorList
                    key={`${plan.pick}-${plan.scope}`}
                    className="max-h-[50vh] overflow-y-auto border-t lg:max-h-[360px]"
                    items={size.strategies.flatMap((id) => {
                      const def = getIndicator(id);
                      return def ? [{ def, params: params[id] ? normalizeParams(def, params[id]) : undefined, tag: id === chartStrategy ? "บนกราฟ" : undefined }] : [];
                    })}
                  />
                </>
              )}
            </div>
            <div className="space-y-1 border-l-2 border-primary/50 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
              {plan.override ? (
                <p className="flex items-start gap-1.5">
                  <span className="flex-1">ใช้ค่าตั้งจากที่บันทึกไว้ <b className="text-foreground">“{plan.override.name}”</b> · {settingsText(config)}</span>
                  <button type="button" onClick={() => set({ override: null })} className="shrink-0 underline underline-offset-2 hover:text-foreground">ใช้ค่าหน้ากราฟแทน</button>
                </p>
              ) : (
                <p>ค่าตั้งตามหน้ากราฟ: {settingsText(config)} · พารามิเตอร์ของแต่ละ indicator ตามที่ปรับไว้ที่นั่น{plan.pick === "custom" && " (กด ⚙ เพื่อไปปรับ)"}</p>
              )}
              <p>กลยุทธ์ที่ “ออกเอง” ใช้ทิศทางและจุดออกของตัวเอง</p>
            </div>
          </Step>

          <Step n={3} optional title="ตัวกรองเทรนด์ใหญ่" open={open === 3} onToggle={() => setOpen(open === 3 ? null : 3)}
            summary={plan.filterOn
              ? <><b className="text-foreground">{plan.filters.length} ตัวกรอง × {plan.htfTfs.length} TF</b> ({HTF_INTERVALS.filter((t) => plan.htfTfs.includes(t)).map((t) => HTF_LABELS[t]).join(" · ") || "—"}) เทียบกับไม่กรอง</>
              : "ปิดอยู่ — ทดสอบกลยุทธ์ตรง ๆ ไม่กรอง"}>
            <label className="flex cursor-pointer items-start gap-3">
              <Switch checked={plan.filterOn} onChange={(filterOn) => set({ filterOn })} aria-label="ลองตัวกรองเทรนด์ใหญ่" />
              <span className="text-[11px] leading-snug"><span className="flex items-center gap-1 font-medium"><Funnel size={13} /> ลองทุกตัวกรอง × ทุก TF ที่เลือก</span>
                <span className="text-[10px] text-muted-foreground">หาว่าตัวกรอง + timeframe ไหนช่วยกลยุทธ์ไหนได้มากที่สุด · จำนวนรอบจะคูณขึ้นตามนี้</span></span>
            </label>
            {plan.filterOn && (
              <>
                <div className="space-y-1.5">
                  <Label>ตัวกรอง <span className="text-muted-foreground">{plan.filters.length} ตัว</span></Label>
                  <div className="flex flex-wrap gap-1">
                    <Chip on={plan.filters.length === REC_FILTERS.length && REC_FILTERS.every((x) => plan.filters.includes(x))} onClick={() => set({ filters: REC_FILTERS })}>แนะนำ {REC_FILTERS.length}</Chip>
                    <Chip on={plan.filters.length === listIndicators().length} onClick={() => set({ filters: listIndicators().map((d) => d.id) })}>ทั้งหมด {listIndicators().length}</Chip>
                    <Chip dashed onClick={() => setPicker("filters")}><Plus size={11} /> เลือกเอง…</Chip>
                    {plan.filters.length > 0 && <Chip onClick={() => set({ filters: [] })}>ล้าง</Chip>}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {plan.filters.slice(0, 10).map((id) => (
                      <span key={id} className="inline-flex h-6 items-center gap-1 border bg-background pl-1.5 text-[10px]">
                        {nameOf(id)}{htfBest(id) && <span className="text-[9px] text-warn">★{HTF_LABELS[htfBest(id)!]}</span>}
                        <button type="button" aria-label="เอาออก" onClick={() => set({ filters: plan.filters.filter((x) => x !== id) })}
                          className="grid h-6 w-5 place-items-center text-muted-foreground hover:text-foreground"><X size={9} /></button>
                      </span>
                    ))}
                    {plan.filters.length > 10 && (
                      <button type="button" onClick={() => setPicker("filters")} className="h-6 border border-dashed px-1.5 text-[10px] text-muted-foreground">+{plan.filters.length - 10} ตัว</button>
                    )}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <Label>Timeframe ของตัวกรอง <span className="text-muted-foreground">ต้องใหญ่กว่าแท่งเทียนที่ทดสอบ</span></Label>
                    <span className="flex gap-1">
                      <Chip on={plan.htfTfs.length === HTF_INTERVALS.length} onClick={() => set({ htfTfs: [...HTF_INTERVALS] })}>ทั้งหมด</Chip>
                      <Chip onClick={() => set({ htfTfs: HTF_INTERVALS.filter((t) => REC_HTF.has(t)) })}>★ แนะนำ</Chip>
                    </span>
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    {HTF_INTERVALS.map((t) => {
                      const on = plan.htfTfs.includes(t);
                      return (
                        <button key={t} type="button" aria-pressed={on} onClick={() => set({ htfTfs: toggle(plan.htfTfs, t) })}
                          className={cn("relative h-8 border text-[11px] font-medium", on ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                          {HTF_LABELS[t]}
                          {REC_HTF.has(t) && <span className={cn("absolute right-0.5 top-0 text-[8px]", on ? "text-primary-foreground" : "text-warn")}>★</span>}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[10px] text-muted-foreground">★ = timeframe ที่ตัวกรองชุดแนะนำทำกำไรมากสุด (ดูที่ป้ายของแต่ละตัวกรองด้านบน)</p>
                </div>
                {noFilterSets > 0 && <p className="text-[10px] text-warn">{noFilterSets} ชุดข้อมูลไม่มีตัวกรองที่ใช้ได้ (TF ไม่เล็กกว่าตัวกรอง) — ชุดนั้นรันแบบไม่กรองอย่างเดียว</p>}
                {skippedPairs > 0 && <p className="text-[10px] text-muted-foreground">ข้าม {skippedPairs.toLocaleString()} คู่ที่ตัวกรองมีตัวกรองในตัวอยู่แล้ว และใช้กับ timeframe นั้นไม่ได้</p>}
                <p className="border-l-2 border-primary/50 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
                  ตัวกรองให้เปิดไม้ได้เฉพาะฝั่งเดียวกับทิศของมันบน timeframe ใหญ่ · ทิศ = สัญญาณล่าสุด (หลังซื้อ = Long ได้ · หลังขาย = Short ได้) ส่วนตัวที่ “ออกเอง” ใช้ฝั่งที่ถืออยู่ ·
                  ใช้เฉพาะแท่ง timeframe ใหญ่ที่ปิดแล้ว · พารามิเตอร์ของตัวกรองตามที่ตั้งไว้ที่หน้ากราฟ
                </p>
              </>
            )}
          </Step>

          <Step n={4} optional title="ลองค่าพารามิเตอร์" open={open === 4} onToggle={() => setOpen(open === 4 ? null : 4)}
            summary={plan.tuneOn
              ? <><b className="text-foreground">{tuneSets.toLocaleString()} ชุดค่า</b> ของ {tuning.length} กลยุทธ์ · ระดับ{TUNE_DEPTHS.find((d) => d.value === plan.tuneDepth)?.label} · เทียบกับค่าที่ตั้งไว้</>
              : "ปิดอยู่ — ใช้ค่าที่ตั้งไว้ของแต่ละ indicator"}>
            <label className="flex cursor-pointer items-start gap-3">
              <Switch checked={plan.tuneOn} onChange={(tuneOn) => set({ tuneOn })} aria-label="ลองค่าพารามิเตอร์" />
              <span className="text-[11px] leading-snug"><span className="flex items-center gap-1 font-medium"><SlidersHorizontal size={13} /> ลองชุดค่ารอบ ๆ ค่าที่ตั้งไว้ของทุกกลยุทธ์ในขั้น 2</span>
                <span className="text-[10px] text-muted-foreground">ระบบเลือกค่าให้: ครึ่งหนึ่งถึงหนึ่งเท่าครึ่งของค่าที่ตั้งไว้ ไม่เกินช่วงที่ indicator อนุญาต · จำนวนรอบจะคูณขึ้นตามนี้</span></span>
            </label>
            <Caution>{TUNE_CAUTION}</Caution>
            {plan.tuneOn && (
              <>
                <div className="space-y-1.5">
                  <Label>ความละเอียด <span className="text-muted-foreground">{plan.tuneDepth === "fast" ? "3" : plan.tuneDepth === "normal" ? "5" : "7"} ค่าต่อพารามิเตอร์</span></Label>
                  <Segmented<TuneDepth> size="sm" value={plan.tuneDepth} onChange={(tuneDepth) => set({ tuneDepth })} options={TUNE_DEPTHS} aria-label="ความละเอียดของชุดค่า" />
                </div>
                {tuning.length > 0 ? (
                  <ul className="max-h-64 divide-y overflow-y-auto border">
                    {tuning.map((t) => (
                      <li key={t.id} className="space-y-0.5 px-2.5 py-1.5">
                        <p className="flex items-baseline gap-2 text-[11px]">
                          <span className="min-w-0 flex-1 truncate font-medium">{nameOf(t.id)}</span>
                          <span className="shrink-0 tabular-nums text-muted-foreground">
                            {t.variants.length < 2 ? "ไม่มีค่าที่ปรับได้" : `${t.variants.length.toLocaleString()} ชุด${t.mode === "sample" ? ` (สุ่มจาก ${fmtCompact(t.combos)})` : ""}`}
                          </span>
                        </p>
                        {t.tuned.slice(0, 4).map((x) => (
                          <p key={x.key} className="truncate text-[10px] tabular-nums text-muted-foreground">{x.label}: {x.values.map((v) => (v === x.now ? `[${v}]` : v)).join(" · ")}</p>
                        ))}
                        {t.tuned.length > 4 && <p className="text-[10px] text-muted-foreground">+ อีก {t.tuned.length - 4} พารามิเตอร์</p>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[10px] text-warn">ยังไม่ได้เลือกกลยุทธ์ในขั้น 2</p>
                )}
                {untuned > 0 && <p className="text-[10px] text-muted-foreground">{untuned} กลยุทธ์ไม่มีพารามิเตอร์ที่เป็นตัวเลขให้ปรับ — รันด้วยค่าที่ตั้งไว้อย่างเดียว</p>}
                <p className="border-l-2 border-primary/50 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
                  [ ] = ค่าที่ตั้งไว้ตอนนี้ (รันด้วยเสมอเพื่อใช้เทียบ) · สวิตช์และตัวเลือกแบบรายการคงตามที่ตั้งไว้ · ชุดที่ indicator บอกว่าใช้ไม่ได้ (เช่น เส้นเร็วยาวกว่าเส้นช้า) ถูกข้าม ·
                  indicator ที่มีพารามิเตอร์มากจะลองทีละตัวก่อน แล้วสุ่มชุดผสมจนครบเพดาน
                </p>
              </>
            )}
          </Step>

          <Step n={5} optional title="ลอง Stop Loss / Take Profit" open={open === 5} onToggle={() => setOpen(open === 5 ? null : 5)}
            summary={stopOn
              ? <><b className="text-foreground">{stopSetCount} ชุด</b> ({STOP_KINDS.filter((k) => plan.stopKinds.includes(k.value)).map((k) => k.label).join(" · ")}) กับ {stopStrategies.length}/{size.strategies.length} กลยุทธ์ · เทียบกับที่ตั้งไว้</>
              : plan.stopsOn ? "เลือกแบบของ SL / TP อย่างน้อย 1 แบบ" : `ปิดอยู่ — ใช้ ${stopText("SL", config.stopLoss)} · ${stopText("TP", config.takeProfit)} ตามที่ตั้งไว้`}>
            <label className="flex cursor-pointer items-start gap-3">
              <Switch checked={plan.stopsOn} onChange={(stopsOn) => set({ stopsOn })} aria-label="ลอง Stop Loss / Take Profit" />
              <span className="text-[11px] leading-snug"><span className="flex items-center gap-1 font-medium"><Target size={13} /> ลองทุกระยะ Stop Loss × ทุกเป้า Take Profit</span>
                <span className="text-[10px] text-muted-foreground">ระยะคิดจากความผันผวนของราคา (ATR) จึงพอดีกับเหรียญและ timeframe นั้น · เป้ากำไรไม่ต่ำกว่าระยะ SL · จำนวนรอบจะคูณขึ้นตามนี้</span></span>
            </label>
            <Caution>{STOP_CAUTION}</Caution>
            {plan.stopsOn && (
              <>
                <div className="space-y-1.5">
                  <Label>แบบของ SL / TP <span className="text-muted-foreground">เลือกได้ทั้งสอง</span></Label>
                  <div className="grid gap-1 sm:grid-cols-2">
                    {STOP_KINDS.map((k) => {
                      const on = plan.stopKinds.includes(k.value);
                      return (
                        <button key={k.value} type="button" role="checkbox" aria-checked={on} onClick={() => set({ stopKinds: toggle(plan.stopKinds, k.value) })}
                          className={cn("flex items-start gap-2 border px-2.5 py-1.5 text-left", on ? "border-primary" : "hover:bg-muted/50")}>
                          <span className={cn("mt-0.5 grid size-4 shrink-0 place-items-center rounded-[4px] border", on ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/50")}>
                            {on && <Check size={11} weight="bold" />}
                          </span>
                          <span className="min-w-0"><span className="block text-[11px] font-medium">{k.label}</span><span className="block text-[10px] leading-snug text-muted-foreground">{k.hint}</span></span>
                        </button>
                      );
                    })}
                  </div>
                  {plan.stopKinds.length === 0 && <p className="text-[10px] text-warn">เลือกอย่างน้อย 1 แบบ — ตอนนี้ขั้นนี้ยังไม่มีผล</p>}
                </div>
                <div className="space-y-1.5">
                  <Label>ความละเอียด <span className="text-muted-foreground">{grid.sl.length * (grid.reward.length + 1)} ชุดต่อแบบ</span></Label>
                  <Segmented<TuneDepth> size="sm" value={plan.stopDepth} onChange={(stopDepth) => set({ stopDepth })} options={TUNE_DEPTHS} aria-label="ความละเอียดของชุด SL / TP" />
                  <p className="text-[10px] leading-snug tabular-nums text-muted-foreground">
                    ระยะ SL: {grid.sl.join(" · ")} เท่าของ ATR × เป้า TP: ไม่ตั้ง · {grid.reward.join(" · ")} เท่าของระยะ SL
                  </p>
                </div>
                {size.strategies.length > 0 && stopStrategies.length < size.strategies.length && (
                  <p className={cn("text-[10px] leading-snug", stopStrategies.length === 0 ? "text-warn" : "text-muted-foreground")}>
                    {size.strategies.length - stopStrategies.length} จาก {size.strategies.length} กลยุทธ์ “ออกเอง” (ใช้จุดออกของตัวเอง ไม่ใช้ SL / TP ของหน้ากราฟ) — ขั้นนี้ไม่มีผลกับกลยุทธ์นั้น
                  </p>
                )}
                <p className="border-l-2 border-primary/50 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
                  แบบ % ใช้ค่ากลางของ ATR(14) เทียบราคาของชุดข้อมูลนั้น — 5m ได้ระยะแคบ 1d ได้ระยะกว้าง · SL / TP ที่ตั้งไว้ตอนนี้รันด้วยเสมอเพื่อใช้เทียบ ·
                  Trailing Stop ค่าธรรมเนียม และทิศทาง คงตามที่ตั้งไว้ที่หน้ากราฟ
                </p>
              </>
            )}
          </Step>

          {(plan.tuneOn || stopOn) && (
            <p className="border-l-2 border-warn/60 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
              การหาค่าที่ดีที่สุดจากอดีตมักได้ค่าที่พอดีกับอดีตเกินไป — ทุกชุดข้อมูลจึงแบ่งเป็น <b className="text-foreground">{Math.round(TUNE_SPLIT * 100)}% แรกไว้หาค่า</b> และ <b className="text-foreground">{100 - Math.round(TUNE_SPLIT * 100)}% หลังไว้ตรวจ</b> ผลแสดงทั้งสองช่วง
            </p>
          )}

          {/* Run bar — on phones it floats just above the menu and follows it as the menu shrinks */}
          <div className="fixed inset-x-3 bottom-[var(--dock-top)] z-20 rounded-xl border bg-background/95 px-3 py-2.5 shadow-lg backdrop-blur transition-[bottom] duration-200 motion-reduce:transition-none lg:sticky lg:inset-x-auto lg:bottom-0 lg:z-10 lg:bg-card lg:p-3 lg:shadow-none">
            <p className="text-[11px] leading-snug tabular-nums">
              {size.sets.length} ชุดข้อมูล × {size.strategies.length} กลยุทธ์{plan.tuneOn && " × ชุดค่า"}{stopOn && " × SL/TP"}{plan.filterOn && " × (ตัวกรอง + ไม่กรอง)"} = <b>{size.runs.toLocaleString()} รอบ</b>
              <span className={cn("ml-1.5 px-1 py-px text-[10px] font-medium", level === "เล็ก" || level === "กลาง" ? "bg-muted text-muted-foreground" : "bg-warn/15 text-warn")}>ชุด{level}</span>
            </p>
            {mounted && ready && (
              <p className="mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground">
                <Clock size={11} className="shrink-0" /> ประมาณ {fmtDur(estimateSeconds(size, speed))} · รันทีละชุดข้อมูล ดูผลที่เสร็จแล้วได้ระหว่างรอ
              </p>
            )}
            {size.runs > 20_000 && !running && (
              <p className="mt-1 flex gap-1 text-[10px] text-warn"><Warning size={12} className="shrink-0" /> ชุดใหญ่ ใช้เวลานาน — ผลบันทึกทีละชุด หยุดหรือปิดหน้าแล้วกลับมารันต่อได้</p>
            )}
            {running ? (
              <Button variant="destructive" size="lg" className="mt-2 h-11 w-full text-sm" onClick={stopLabRun}>
                <Stop size={14} weight="fill" /> หยุด (เสร็จแล้ว {lab.run!.datasets.filter((d) => d.status !== "pending").length}/{lab.run!.datasets.length} ชุด)
              </Button>
            ) : (
              <Button size="lg" className="mt-2 h-11 w-full text-sm" disabled={!ready} onClick={() => void start()}>
                <Play size={14} weight="fill" /> รัน {size.runs.toLocaleString()} รอบ
              </Button>
            )}
            {tooBig && (
              <p className="mt-1 flex gap-1 text-[10px] text-warn"><Warning size={12} className="shrink-0" />
                ชุดข้อมูลหนึ่งมี {size.setRuns.toLocaleString()} รอบ เกิน {LAB_MAX_SET_RUNS.toLocaleString()} — ลดจำนวนกลยุทธ์ ระดับความละเอียดของขั้น 4 / 5 หรือตัวกรอง</p>
            )}
            {!ready && missing && <p className="mt-1 text-[10px] text-warn">ยังไม่ได้เลือก: {missing}</p>}
          </div>
        </div>

        {/* ═══ Runs: progress + results ═══ */}
        <div ref={resultsRef} className="mt-4 min-w-0 scroll-mt-16 space-y-3 lg:mt-0">
          {run && (
            <section className="space-y-2 border bg-card p-3">
              <div className="flex items-center gap-2">
                <ClockCounterClockwise size={14} className="shrink-0 text-muted-foreground" />
                <select value={run.id} onChange={(e) => { setViewId(e.target.value); setConfirmDelete(false); }} aria-label="รอบการทดสอบ"
                  className="h-9 min-w-0 flex-1 border bg-background px-2 text-[11px] tabular-nums outline-none focus:border-ring">
                  {runList.map((r) => <option key={r.id} value={r.id}>{r.id === lab.run?.id && running ? "● " : ""}{runTitle(r)}</option>)}
                </select>
                {confirmDelete ? (
                  <>
                    <Button variant="destructive" size="lg" onClick={() => void remove()}><Trash size={14} /> ลบ</Button>
                    <Button variant="outline" size="lg" onClick={() => setConfirmDelete(false)}>ยกเลิก</Button>
                  </>
                ) : (
                  <Button variant="outline" size="icon-lg" disabled={live} onClick={() => setConfirmDelete(true)} aria-label="ลบรอบนี้" title="ลบรอบนี้ออกจากเครื่อง"><Trash size={14} /></Button>
                )}
              </div>
              <p className="text-[10px] leading-snug tabular-nums text-muted-foreground">
                {run.window
                  ? <>ช่วง {fmtDate(run.window.start, true)} → {fmtDate(run.window.end, true)} ({fmtDays(run.window.end - run.window.start)})</>
                  : "ไฟล์ CSV"}
                {" · "}{run.runs.toLocaleString()} รอบ · {settingsText(run.config)}
                {run.variants && " · ลองชุดค่าพารามิเตอร์"}
                {run.shape?.some((x) => x.x > 1) && " · ลองชุด SL / TP"}
                {run.plan.override && ` · ค่าตั้งจาก “${run.plan.override.name}”`}
              </p>

              {(live || interrupted) && prog && (
                <>
                  <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
                    <span className="flex min-w-0 items-center gap-1.5 font-medium">
                      {live ? <CircleNotch size={13} className="shrink-0 animate-spin" /> : <Warning size={13} className="shrink-0 text-warn" />}
                      <span className="truncate">
                        {live
                          ? lab.progress ? `กำลัง${lab.progress.stage === "run" ? "รัน" : "โหลด"} ${datasetLabel(run.datasets[lab.progress.index])}` : "กำลังเริ่ม…"
                          : `หยุดไว้ — เหลือ ${leftSets} ชุดข้อมูล`}
                      </span>
                    </span>
                    <span className="shrink-0 text-muted-foreground">{Math.round(prog.ratio * 100)}%{live && ` · เหลือประมาณ ${fmtDur(prog.left)}`}</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary transition-[width]" style={{ width: `${Math.round(prog.ratio * 100)}%` }} /></div>
                </>
              )}

              <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
                {run.datasets.map((d, i) => {
                  const cur = live && lab.progress?.index === i ? lab.progress : null;
                  return (
                    <span key={d.key} title={d.error}
                      className={cn("inline-flex h-6 items-center gap-1 border px-1.5 text-[10px] tabular-nums",
                        d.status === "done" ? "border-up/40" : d.status === "error" ? "border-down/50 text-down" : cur ? "border-primary" : "text-muted-foreground")}>
                      {d.status === "done" ? <Check size={10} className="text-up" /> : d.status === "error" ? <Warning size={10} /> : cur ? <CircleNotch size={10} className="animate-spin" /> : null}
                      {datasetLabel(d)}
                      {cur && (
                        <span className="text-muted-foreground">
                          {cur.stage === "load" ? `โหลด ${fmtCompact(cur.loaded)}/${fmtCompact(d.bars)}` : cur.stage === "filter" ? "โหลดตัวกรอง" : `รัน ${Math.round((cur.done / Math.max(1, cur.total)) * 100)}%`}
                        </span>
                      )}
                    </span>
                  );
                })}
              </div>
              {failedSets.length > 0 && (
                <p className="text-[10px] leading-snug text-down">
                  รันไม่ได้ {failedSets.length} ชุด: {failedSets.slice(0, 3).map((d) => `${datasetLabel(d)} (${d.error})`).join(" · ")}{failedSets.length > 3 && " …"}
                </p>
              )}
              {lab.error && live && <p className="text-[10px] text-warn">{lab.error}</p>}
              <div className="flex flex-wrap gap-1.5">
                {interrupted && (
                  <Button size="lg" disabled={running} onClick={() => void resume()}><Play size={13} weight="fill" /> รันต่อ ({leftSets} ชุดที่เหลือ)</Button>
                )}
                {!interrupted && !live && failedSets.length > 0 && (
                  <Button variant="outline" size="lg" disabled={running} onClick={() => void resume()}><Play size={13} weight="fill" /> ลองชุดที่ผิดพลาดอีกครั้ง</Button>
                )}
                <Button variant="outline" size="lg" onClick={() => { setPlan({ ...DEFAULT_PLAN, ...run.plan }); setOpen(null); }}>ใช้แผนของรอบนี้</Button>
              </div>
            </section>
          )}

          {mounted && !run && (
            <section className="space-y-3 border bg-card p-4 text-[11px] leading-relaxed">
              <h2 className="text-xs font-semibold">ผลการทดสอบจะแสดงตรงนี้</h2>
              <p className="text-muted-foreground">
                จัดอันดับเร็ว ๆ: กดชุดสำเร็จ <b className="text-foreground">“จัดอันดับทุกกลยุทธ์บนกราฟนี้”</b> แล้วกดรัน — ได้อันดับของทุกกลยุทธ์บนเหรียญ + timeframe เดียวกับหน้ากราฟ
              </p>
              <p className="text-muted-foreground">จะทดสอบกว้างกว่านั้น ตั้งแผนทางซ้าย: ข้อมูล (หลายเหรียญ / หลาย timeframe) → กลยุทธ์ → ตัวกรองเทรนด์ใหญ่ → ลองค่าพารามิเตอร์ → ลอง Stop Loss / Take Profit ผลสรุปเป็นมุมมอง:</p>
              <ul className="space-y-1.5">
                <li><b>อันดับ</b> — ทุกกลยุทธ์เรียงจากดีสุด เลือกเรียงตามกำไร อัตราชนะ Profit Factor Drawdown Sharpe หรือจำนวนเทรด</li>
                <li><b>กลยุทธ์</b> — ค่าเฉลี่ยทุกชุดข้อมูล พร้อมจำนวนชุดที่มีกำไร และชุดที่แย่สุด (เมื่อทดสอบหลายชุด)</li>
                <li><b>แบ่งเงิน</b> — ถ้าแบ่งเงินก้อนเดียวให้ทุกเหรียญเท่ากัน จบแล้วเหลือเท่าไร ระหว่างทางร่วงหนักแค่ไหน (เมื่อทดสอบตั้งแต่ 2 เหรียญ)</li>
                <li><b>เหรียญ × TF</b> — ตารางสี ดูทันทีว่าเหรียญ / timeframe ไหนได้ผล (เมื่อทดสอบหลายชุด)</li>
                <li><b>ตัวกรอง</b> — ตัวกรอง + timeframe ไหนเพิ่มกำไรมากสุด (เมื่อเปิดขั้นที่ 3)</li>
                <li><b>ค่าที่ลอง</b> — ค่าพารามิเตอร์แต่ละค่า และ SL / TP แต่ละชุด ได้ผลอย่างไร ทั้งช่วงหาค่าและช่วงตรวจ (เมื่อเปิดขั้นที่ 4 / 5)</li>
              </ul>
              <p className="text-muted-foreground">
                แตะแถวของผลเพื่อดูกราฟ จุดเข้า-ออก และสรุป · กด <BookmarkSimple size={12} className="inline align-[-2px]" /> เพื่อบันทึกผลนั้นไปเทียบกันที่ “ที่บันทึกไว้” ·
                ทุกรอบบันทึกไว้ในเครื่อง หยุดแล้วกลับมารันต่อ หรือเปิดดูผลรอบเก่าได้
              </p>
            </section>
          )}

          {run && !summary && (
            <p className="border bg-card p-4 text-center text-[11px] text-muted-foreground">
              {live ? "กำลังรันชุดแรก — ผลจะขึ้นเมื่อชุดข้อมูลแรกเสร็จ" : doneKeys.length ? "กำลังอ่านผลจากเครื่อง…" : "รอบนี้ยังไม่มีชุดข้อมูลที่รันเสร็จ"}
            </p>
          )}
          {(saving || saveNote) && (
            <div className="flex items-center gap-2 border border-primary/40 bg-primary/5 px-3 py-2 text-[11px]" role="status">
              {saving ? (
                <>
                  <CircleNotch size={13} className="shrink-0 animate-spin" />
                  <span className="min-w-0 flex-1 truncate tabular-nums">กำลังบันทึก {saving.done + 1}/{saving.total} · {saving.label}</span>
                  <Button variant="outline" size="sm" onClick={() => saveCtrl.current?.abort()}>หยุด</Button>
                </>
              ) : saveNote && (
                <>
                  <BookmarkSimple size={13} weight="fill" className="shrink-0 text-primary" />
                  <span className="min-w-0 flex-1">
                    บันทึกแล้ว {saveNote.saved} ผล
                    {saveNote.failed > 0 && <span className="text-down"> · ไม่สำเร็จ {saveNote.failed} ({saveNote.first})</span>}
                  </span>
                  <Link href="/saved/results" className="shrink-0 font-medium underline-offset-2 hover:underline">เปิดตารางเทียบ</Link>
                  <button type="button" onClick={() => setSaveNote(null)} aria-label="ปิด" className="grid size-6 shrink-0 place-items-center text-muted-foreground hover:text-foreground"><X size={12} /></button>
                </>
              )}
            </div>
          )}
          {run && summary && (
            <ResultsView key={run.id} run={run} sum={summary} onSaveMany={(refs) => void saveRows(refs)} onBot={basketToBot}
              act={{ onOpen: (ref) => setViewing(ref), onSave: (ref) => void saveRows([ref]), isSaved, busy: !!saving }} />
          )}
        </div>
      </main>

      {/* Chart + summary of the backtest picked in the results */}
      <Sheet
        open={!!viewSetup}
        onClose={() => setViewing(null)}
        className="sm:w-[min(1120px,96vw)] max-sm:max-h-[94dvh]"
        title={viewSetup ? <>{viewSetup.def.name} <span className="font-normal text-muted-foreground">· {viewSetup.label}</span></> : ""}
        description={viewSetup && viewing && run
          ? [
              setupText(run, viewing, viewing.key).params && `ชุดค่า: ${setupText(run, viewing, viewing.key).params}`,
              viewing.f ? `กรองด้วย ${filterLabel(viewing.f)}` : "ไม่ใช้ตัวกรอง",
              settingsText(viewSetup.config),
              viewRow?.a && viewRow.b && `ช่วงหาค่า ${fmtPct(viewRow.a.ret, 1)} → ช่วงตรวจ ${fmtPct(viewRow.b.ret, 1)}`,
            ].filter(Boolean).join(" · ")
          : undefined}
      >
        {viewSetup && viewing && run && (
          <BacktestView
            key={setupId(viewSetup.view)}
            setup={viewSetup.view}
            crypto
            actions={(loaded) => {
              const saved = savedKeys.has(viewSetup.savedKey);
              return (
                <>
                  <Button size="lg" disabled={!loaded || !!saving}
                    title={saved ? "บันทึกผลล่าสุดทับรายการเดิมใน “ที่บันทึกไว้”" : "บันทึกกลยุทธ์ ค่าที่ตั้ง และผลนี้ ไปที่ “ที่บันทึกไว้”"}
                    onClick={() => {
                      if (!loaded) return;
                      saveRow(run, viewing, new AbortController().signal, loaded)
                        .then(() => { refreshSaved(); setSaveNote({ saved: 1, failed: 0 }); })
                        .catch((err) => setError(`บันทึกไม่สำเร็จ: ${err instanceof Error ? err.message : String(err)}`));
                    }}>
                    <BookmarkSimple size={14} weight={saved ? "fill" : "regular"} /> {saved ? "บันทึกแล้ว" : "บันทึกผลนี้"}
                  </Button>
                  <Button variant="outline" size="lg" onClick={() => openOnChart(viewing)} title="เปิดที่หน้ากราฟเพื่อปรับค่า indicator และการเทรด">
                    <ChartLine size={14} /> ปรับค่าที่หน้ากราฟ
                  </Button>
                </>
              );
            }}
          />
        )}
      </Sheet>

      <SymbolPicker
        key={`coins-${picker === "coins"}`}
        open={picker === "coins"}
        onClose={() => setPicker(null)}
        symbol={chartSymbol}
        onPick={() => undefined}
        selected={plan.coins}
        onSelected={(coins) => set({ coins })}
        multiOnly
      />
      <IndicatorPicker
        open={picker === "strategies"}
        onClose={() => setPicker(null)}
        title="Indicator ที่จะทดสอบ"
        description="เลือกได้หลายตัว — ใช้ค่าที่ตั้งไว้ของแต่ละตัว"
        selected={plan.ids}
        multi
        onPick={(id) => set({ ids: toggle(plan.ids, id) })}
        favorites={favorites}
        onToggleFavorite={(id) => setFavorites((prev) => toggle(prev, id))}
      />
      <IndicatorPicker
        open={picker === "filters"}
        onClose={() => setPicker(null)}
        title="Indicator ที่ใช้เป็นตัวกรองเทรนด์ใหญ่"
        description="เลือกได้หลายตัว — แต่ละตัวจะรันบนทุก timeframe ที่เลือก"
        selected={plan.filters}
        multi
        onPick={(id) => set({ filters: toggle(plan.filters, id) })}
        favorites={favorites}
        onToggleFavorite={(id) => setFavorites((prev) => toggle(prev, id))}
      />
    </div>
  );
}
