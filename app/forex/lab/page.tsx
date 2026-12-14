"use client";

/**
 * Forex test lab: one plan — pairs × timeframes × period × strategies × trend filters, and optionally the
 * parameter sets and Stop Loss / Take Profit sets to try on them — run in one go.
 *
 * The forex counterpart of /klines/lab, built from the same parts: its plan steps, its "look for better
 * settings" logic, its summaries and its result views. What is its own: the candles (kept on this device,
 * the missing ones fetched from the forex data provider only when Run is pressed, with the cost shown first),
 * the cost of trading (a spread in pips per pair) and where its runs are stored.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  BookmarkSimple, CaretDown, ChartLine, Check, CircleNotch, Clock, ClockCounterClockwise, CloudArrowDown, Funnel, GearSix, HardDrives,
  Lightning, ListBullets, Play, Plus, SlidersHorizontal, Stop, Target, Trash, Warning, X,
} from "@phosphor-icons/react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Sheet } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { htfBest } from "@/lib/engine/htf";
import { categoriesInUse, getIndicator, normalizeParams, sourcesInUse } from "@/lib/engine/registry";
import {
  CATEGORY_LABELS, DEFAULT_CONFIG, HTF_LABELS, SOURCE_LABELS,
  type BacktestConfig, type Category, type Params, type Source, type StopRule,
} from "@/lib/engine/types";
import { FX_HTF, isFxTf, type FxTf } from "@/lib/forex/bars";
import { fxIndicators, fxUsable } from "@/lib/forex/indicators";
import { FX_GROUP_LABELS, FX_PAIRS, fxPair, type FxGroup } from "@/lib/forex/pairs";
import type { FxDayUsage } from "@/lib/forex/usage";
import { listSaved, onSavedChange, setupKey } from "@/lib/saved/strategies";
import { setupId } from "@/app/klines/lib/backtest-load";
import { fmtDate, fmtDays, fmtPct } from "@/app/klines/lib/format";
import { inScope, type RankScope } from "@/app/klines/lib/scope";
import { useLocalState } from "@/app/klines/lib/use-local-state";
import { readSpeed, workOf } from "@/app/klines/lab/lib/plan";
import { summarize } from "@/app/klines/lab/lib/results";
import { setupText, type RowRef } from "@/app/klines/lab/lib/setup";
import type { LabRow } from "@/app/klines/lab/lib/store";
import { STOP_KINDS, stopCount, stopGrid, TUNE_DEPTHS, TUNE_SPLIT, tunePlan, usesStops, type TuneDepth } from "@/app/klines/lab/lib/tune";
import { Chip, filterLabel, fmtCompact, fmtDur, Label, LabWordsProvider, nameOf, Step, type LabWords } from "@/app/klines/lab/ui/parts";
import { ResultsView } from "@/app/klines/lab/ui/results";
import { BacktestView } from "@/app/klines/ui/backtest-view";
import { IndicatorList } from "@/app/klines/ui/indicator-info";
import { fxLoadBacktest } from "../lib/backtest-load";
import { FxError, fxAlertsCall, listFxStore, readKey, writeKey } from "../lib/client";
import { openOnForex } from "../lib/open";
import { QuotaMeter } from "../ui/data-sheet";
import { FxNav, Unlock } from "../ui/fields";
import type { FxCosts } from "../ui/settings";
import { FxIndicatorSheet } from "../ui/sheets";
import {
  cleanFxPlan, FX_ALL, FX_DEFAULT_PLAN, FX_LAB_MAX_BASE, FX_LAB_TFS, FX_MAJORS, FX_PERIODS, FX_PLAN_KEY, FX_REC_FILTERS, fxEstimateSeconds, fxSetLabel, fxSizeOf, fxSymbol,
  type FxLabPlan, type FxStored,
} from "./lib/plan";
import {
  FX_LAB_MAX_SET_RUNS, forgetFxLabRun, fxShapeOfRun, getFxLabServerState, getFxLabState, resumeFxLabRun, startFxLabRun, stopFxLabRun, subscribeFxLab,
  type FxLabProgress,
} from "./lib/runner";
import { fxRowSetup, saveFxRow } from "./lib/setup";
import { deleteFxRun, getFxDatasetRows, getFxRows, listFxRuns, type FxLabRun } from "./lib/store";

const FX_DEFAULT_CONFIG: BacktestConfig = { ...DEFAULT_CONFIG, feesPct: 0, slippagePct: 0 };
const WORDS: LabWords = { unit: "คู่เงิน", symbol: fxSymbol };
const GROUPS: FxGroup[] = ["major", "cross", "metal"];
const noSubscribe = () => () => {};

const MODE_LABEL = { long: "Long อย่างเดียว", short: "Short อย่างเดียว", both: "Long + Short" } as const;
const stopText = (label: string, r: StopRule) => `${label} ${r.kind === "none" ? "ปิด" : r.kind === "pct" ? `${r.value}%` : `${r.value}×ATR`}`;
const settingsText = (c: BacktestConfig) =>
  `${MODE_LABEL[c.mode]} · ${stopText("SL", c.stopLoss)} · ${stopText("TP", c.takeProfit)}${c.trailing.kind !== "none" ? ` · ${stopText("Trailing", c.trailing)}` : ""}`;

/** Whether the indicator's settings differ from its defaults */
function isTuned(id: string, params: Record<string, Params>): boolean {
  const def = getIndicator(id);
  const p = params[id];
  if (!def || !p) return false;
  const n = normalizeParams(def, p);
  return def.params.some((pd) => !pd.locked && n[pd.key] !== pd.default);
}

/** Seconds of computing left of a run, and how far it is (0–1), from the speed measured on this device */
function progressOf(run: FxLabRun, progress: FxLabProgress | null, workPerSecond: number) {
  let total = 0;
  let left = 0;
  run.datasets.forEach((d, i) => {
    const work = workOf(d.bars, fxShapeOfRun(run), d.pairs.length) / workPerSecond;
    total += work;
    if (d.status !== "pending") return;
    left += progress && i === progress.index && progress.stage === "run" ? work * (1 - progress.done / Math.max(1, progress.total)) : work;
  });
  return { left, ratio: total > 0 ? 1 - left / total : 0 };
}

function runTitle(r: FxLabRun): string {
  const sets = r.datasets.length;
  const done = r.datasets.filter((d) => d.status === "done").length;
  return `${fmtDate(r.createdAt, true)} · ${r.plan.coins.length} คู่เงิน × ${r.plan.tfs.length} TF · ${r.strategies.length} กลยุทธ์ · ${done}/${sets} ชุด`;
}

export default function ForexLabPage() {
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
      .catch((err) => !(err instanceof FxError && err.status === 401))
      .then((ok) => {
        if (ok) { writeKey(password); setKey(password); } else setError("รหัสผ่านไม่ถูกต้อง");
      })
      .finally(() => setBusy(false));
  };
  const lock = useCallback((message: string) => { writeKey(null); setKey(""); setError(message); }, []);

  if (key) return <Lab apiKey={key} onRefused={lock} />;
  return (
    <div className="min-h-[calc(100dvh-var(--shell))] bg-background text-foreground">
      <PageHeader className="max-w-3xl" title="ห้องทดสอบ Forex" sub="หลายคู่เงิน × หลาย timeframe × หลายกลยุทธ์ แล้วจัดอันดับ" />
      <main className="mx-auto max-w-3xl space-y-4 px-3 py-4 lg:px-4">
        {key === "" && <Unlock busy={busy} error={error} onSubmit={unlock} />}
      </main>
    </div>
  );
}

function Lab({ apiKey, onRefused }: { apiKey: string; onRefused: (message: string) => void }) {
  const router = useRouter();
  const mounted = useSyncExternalStore(noSubscribe, () => true, () => false);
  const [planRaw, setPlan] = useLocalState<FxLabPlan>(FX_PLAN_KEY, FX_DEFAULT_PLAN);
  const plan = useMemo(() => cleanFxPlan(planRaw), [planRaw]);
  // Settings of the Forex chart page — the lab tests every indicator with what is set there
  const [paramsById] = useLocalState<Record<string, Params>>("fx.params", {});
  const [chartConfig] = useLocalState<BacktestConfig>("fx.config", FX_DEFAULT_CONFIG);
  const [costsBy] = useLocalState<Record<string, FxCosts>>("fx.costs", {});
  const [chartPairRaw] = useLocalState("fx.pair", "EURUSD");
  const [chartStrategyRaw] = useLocalState("fx.strategy", "supertrend");
  const [chartTfRaw] = useLocalState<FxTf>("fx.tf", "1h");
  // The stars of the indicator list are shared with the crypto pages
  const [favorites] = useLocalState<string[]>("klines.favorites", []);
  const lab = useSyncExternalStore(subscribeFxLab, getFxLabState, getFxLabServerState);

  const [open, setOpen] = useState<number | null>(1);
  const [showDefs, setShowDefs] = useState(false);
  const [picker, setPicker] = useState<null | "strategies" | "filters">(null);
  const [local, setLocal] = useState<{ stored: FxStored; runs: FxLabRun[] }>({ stored: [], runs: [] });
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

  // ─── What the device keeps, the stored runs, today's credits (none of it spends a credit) ───
  const reload = useCallback(() => {
    void Promise.all([listFxStore().catch(() => []), listFxRuns().catch(() => [])]).then(([stored, runs]) => setLocal({ stored, runs }));
  }, []);
  const activeStatus = lab.run?.status;
  const finishedCount = lab.finished.length;
  useEffect(() => { reload(); }, [reload, activeStatus, finishedCount]);

  const [viewUsage, setViewUsage] = useState<FxDayUsage | null>(null);
  const [watching, setWatching] = useState(0);
  useEffect(() => {
    let alive = true;
    fxAlertsCall(apiKey, "view")
      .then((r) => { if (alive) { setViewUsage(r.view.usage); setWatching(r.view.watches.length); } })
      .catch((err) => { if (alive && err instanceof FxError && err.status === 401) onRefused("รหัสผ่านที่เครื่องนี้จำไว้ใช้ไม่ได้แล้ว — ใส่ใหม่"); });
    return () => { alive = false; };
  }, [apiKey, onRefused, activeStatus]);
  // The count a running fetch reported is newer than the one read when the page opened
  const usage = lab.usage && (!viewUsage || lab.usage.day !== viewUsage.day || lab.usage.used >= viewUsage.used) ? lab.usage : viewUsage;
  const creditsLeft = usage ? Math.max(0, usage.limit - usage.used) : null;

  // ─── Plan ─────────────────────────────────────────────────────────────────
  const set = useCallback((patch: Partial<FxLabPlan>) => setPlan((p) => ({ ...cleanFxPlan(p), ...patch })), [setPlan]);
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const params = useMemo(() => ({ ...paramsById, ...(plan.override?.params ?? {}) }), [paramsById, plan.override]);
  const config = plan.override?.config ?? chartConfig;
  const spreads = useMemo(() => Object.fromEntries(Object.entries(costsBy).map(([id, c]) => [id, c.spread])), [costsBy]);
  const spreadOf = (id: string) => spreads[id] ?? fxPair(id)?.spread ?? 0;
  const size = useMemo(
    () => fxSizeOf(plan, { now, favorites, params, stored: local.stored, config }),
    [plan, now, favorites, params, local.stored, config],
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
  const tooBig = size.setRuns > FX_LAB_MAX_SET_RUNS;
  // Re-read after each dataset: the run measures the speed as it goes
  const workSpeed = useMemo(() => (mounted && finishedCount >= 0 ? readSpeed().work : 12e6), [mounted, finishedCount]);
  const all = useMemo(() => fxIndicators(), []);
  const scopes: RankScope[] = ["all", "fav", ...sourcesInUse(), ...categoriesInUse()];
  const scopeLabel = (s: RankScope) =>
    s === "all" ? "ทั้งหมด" : s === "fav" ? "★ โปรด" : s in SOURCE_LABELS ? SOURCE_LABELS[s as Source].split(" · ")[0] : CATEGORY_LABELS[s as Category];
  const scopeCount = (s: RankScope) => all.filter((d) => inScope(d, s, favorites)).length;
  const period = FX_PERIODS.find((x) => x.id === plan.period);
  const periodText = plan.period === "custom" && size.window
    ? `${fmtDate(size.window.start, true).split(",")[0]} → ${size.window.toNow ? "ปัจจุบัน" : fmtDate(size.window.end, true).split(",")[0]}`
    : period?.label;
  const cutSets = size.sets.filter((s) => s.cut).length;
  const noFilterSets = plan.filterOn ? size.sets.filter((s) => s.pairs.length === 0).length : 0;
  const level = size.runs > 100_000 ? "ใหญ่มาก" : size.runs > 20_000 ? "ใหญ่" : size.runs > 2_000 ? "กลาง" : "เล็ก";
  const ready = size.sets.length > 0 && size.strategies.length > 0 && !tooBig;
  const missing = [
    !size.sets.length && (!plan.coins.length ? "คู่เงิน" : !plan.tfs.length ? "timeframe" : "ระยะเวลา"),
    !size.strategies.length && "กลยุทธ์",
  ].filter(Boolean).join(" · ");
  const fetching = !plan.offline && size.credits > 0;
  const shortOfCredits = fetching && creditsLeft !== null && size.credits > creditsLeft;

  const chartPair = fxPair(chartPairRaw)?.id ?? "EURUSD";
  const chartTf: FxTf = isFxTf(chartTfRaw) ? chartTfRaw : "1h";
  const chartStrategy = fxUsable(chartStrategyRaw) && getIndicator(chartStrategyRaw) ? chartStrategyRaw : "supertrend";
  const chartName = nameOf(chartStrategy);
  const chartLabel = `${fxSymbol(chartPair)} ${chartTf}`;
  const plain = { filterOn: false, tuneOn: false, stopsOn: false };
  const presets: { label: string; hint: string; plan: Partial<FxLabPlan> }[] = [
    { label: "จัดอันดับทุกกลยุทธ์บนกราฟนี้", hint: `${chartLabel} · ${scopeCount("all")} กลยุทธ์`, plan: { coins: [chartPair], tfs: [chartTf], pick: "scope", scope: "all", ...plain } },
    { label: "หาตัวกรองให้กลยุทธ์บนกราฟ", hint: `${chartName} · ${chartLabel} × ตัวกรองแนะนำ`, plan: { coins: [chartPair], tfs: [chartTf], pick: "custom", ids: [chartStrategy], ...plain, filterOn: true, filters: FX_REC_FILTERS, htfTfs: [...FX_HTF] } },
    { label: "หาค่าพารามิเตอร์ของกลยุทธ์บนกราฟ", hint: `${chartName} · ${chartLabel} × ชุดค่ารอบที่ตั้งไว้`, plan: { coins: [chartPair], tfs: [chartTf], pick: "custom", ids: [chartStrategy], ...plain, tuneOn: true } },
    { label: "หา SL / TP ของกลยุทธ์บนกราฟ", hint: `${chartName} · ${chartLabel} × ชุด SL / TP`, plan: { coins: [chartPair], tfs: [chartTf], pick: "custom", ids: [chartStrategy], ...plain, stopsOn: true } },
    { label: "หา timeframe ของกลยุทธ์บนกราฟ", hint: `${chartName} × 1h · 2h · 4h · 1d (แท่ง 1h ชุดเดียว)`, plan: { coins: [chartPair], tfs: ["1h", "2h", "4h", "1d"], pick: "custom", ids: [chartStrategy], ...plain } },
    { label: "กลยุทธ์บนกราฟ × คู่หลัก", hint: `${FX_MAJORS.length} คู่ × 1h · 4h`, plan: { coins: FX_MAJORS, tfs: ["1h", "4h"], pick: "custom", ids: [chartStrategy], ...plain } },
    { label: "จัดอันดับทุกกลยุทธ์ × คู่หลัก", hint: `${FX_MAJORS.length} คู่ × 4h × 2 ปี`, plan: { coins: FX_MAJORS, tfs: ["4h"], period: "2y", pick: "scope", scope: "all", ...plain } },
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
      ? getFxRows(runId)
      : Promise.all(need.map((k) => getFxDatasetRows(runId, k).then((r) => [k, r] as const))).then((got) => {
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
  const prog = useMemo(() => (run ? progressOf(run, live ? lab.progress : null, workSpeed) : null), [run, live, lab.progress, workSpeed]);
  const leftSets = run ? run.datasets.filter((d) => d.status !== "done").length : 0;
  const failedSets = run ? run.datasets.filter((d) => d.status === "error") : [];
  const interrupted = !!run && !live && run.status !== "done" && leftSets > 0;

  const start = async () => {
    setError(null);
    try {
      const id = await startFxLabRun(plan, { key: apiKey, favorites, params, config, spreads });
      setViewId(id);
      requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const resume = async () => {
    if (!run) return;
    setError(null);
    try {
      await resumeFxLabRun(run.id, apiKey);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const remove = async () => {
    if (!run) return;
    setConfirmDelete(false);
    await deleteFxRun(run.id).catch(() => { /* already gone */ });
    forgetFxLabRun(run.id);
    setViewId(null);
    setRows(null);
    reload();
  };

  // ─── One backtest of the run: view it, save it, open it on the Forex chart page ──
  const refreshSaved = useCallback(() => {
    listSaved().then((list) => setSavedKeys(new Set(list.map((x) => setupKey(x))))).catch(() => { /* no local database — saving reports the error */ });
  }, []);
  useEffect(() => {
    refreshSaved();
    return onSavedChange(refreshSaved);
  }, [refreshSaved]);
  useEffect(() => () => saveCtrl.current?.abort(), []);

  const viewSetup = useMemo(() => (run && viewing ? fxRowSetup(run, viewing) : null), [run, viewing]);
  /** The stored row of the backtest being viewed (its two parts, when the run looked for settings) */
  const viewRow = useMemo(() => {
    if (!viewing || !run || rows?.id !== run.id) return undefined;
    return rows.map.get(viewing.key)?.find((r) => r.s === viewing.s && r.f === viewing.f && (r.p ?? 0) === (viewing.p ?? 0) && (r.x ?? 0) === (viewing.x ?? 0));
  }, [viewing, run, rows]);
  const isSaved = useCallback((ref: RowRef) => {
    const st = run ? fxRowSetup(run, ref) : null;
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
      const st = fxRowSetup(run, refs[i]);
      setSaving({ done: i, total: refs.length, label: st ? `${st.def.name} · ${st.label}` : "" });
      try {
        await saveFxRow(run, refs[i], ctrl.signal);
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

  /** Put one backtest of the run on the Forex chart page, with the settings the run used */
  const openOnChart = (ref: RowRef) => {
    const st = run ? fxRowSetup(run, ref) : null;
    if (st && openOnForex(st.open)) router.push("/forex");
  };
  /** Open the Forex chart page on this indicator to change its settings */
  const tune = (id: string) => {
    const def = getIndicator(id);
    if (def && openOnForex({ pair: chartPair, tf: chartTf, indicatorId: id, params: normalizeParams(def, params[id]), config: chartConfig })) router.push("/forex");
  };

  return (
    <div className="min-h-[calc(100dvh-var(--shell))] bg-background pb-36 text-foreground lg:pb-6">
      <PageHeader
        className="max-w-[1400px]"
        title="ห้องทดสอบ Forex"
        sub={running
          ? <span className="flex items-center gap-1.5"><CircleNotch size={12} className="shrink-0 animate-spin" /> กำลังรัน — เปิดหน้าอื่นได้ ผลยังรันต่อ</span>
          : "หลายคู่เงิน × หลาย timeframe × หลายกลยุทธ์ แล้วจัดอันดับ"}
      >
        <FxNav current="lab" alerts={watching} />
      </PageHeader>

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
          </div>

          <Step n={1} title="ข้อมูลที่ใช้ทดสอบ" open={open === 1} onToggle={() => setOpen(open === 1 ? null : 1)}
            summary={<><b className="text-foreground">{plan.coins.length} คู่เงิน</b> ({plan.coins.slice(0, 3).map(fxSymbol).join(", ") || "—"}{plan.coins.length > 3 && ` +${plan.coins.length - 3}`}) × <b className="text-foreground">{plan.tfs.length} TF</b> ({FX_LAB_TFS.filter((t) => (plan.tfs as string[]).includes(t)).join(" · ") || "—"}) × <b className="text-foreground">{periodText}</b> = {size.sets.length} ชุดข้อมูล</>}>
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-1">
                <Label>คู่เงิน <span className="text-muted-foreground">{plan.coins.length}/{FX_PAIRS.length}</span></Label>
                <span className="ml-auto flex flex-wrap gap-1">
                  <Chip onClick={() => set({ coins: [chartPair] })}>บนกราฟ ({fxSymbol(chartPair)})</Chip>
                  <Chip onClick={() => set({ coins: FX_MAJORS })}>คู่หลัก {FX_MAJORS.length}</Chip>
                  <Chip onClick={() => set({ coins: FX_ALL })}>ทั้งหมด</Chip>
                  <Chip onClick={() => set({ coins: [] })}>ล้าง</Chip>
                </span>
              </div>
              {GROUPS.map((g) => (
                <div key={g} className="space-y-1">
                  <p className="text-[10px] text-muted-foreground">{FX_GROUP_LABELS[g]}</p>
                  <div className="grid grid-cols-4 gap-1">
                    {FX_PAIRS.filter((x) => x.group === g).map((x) => {
                      const on = plan.coins.includes(x.id);
                      return (
                        <button key={x.id} type="button" aria-pressed={on} onClick={() => set({ coins: FX_ALL.filter((id) => (id === x.id ? !on : plan.coins.includes(id))) })}
                          title={`ต้นทุน ${spreadOf(x.id)} pip ต่อรอบ`}
                          className={cn("h-8 border text-[11px] font-medium tabular-nums transition-colors", on ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                          {x.symbol}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              {plan.coins.length === 0 && <p className="text-[10px] text-warn">ยังไม่ได้เลือกคู่เงิน</p>}
            </div>

            <div className="space-y-1.5">
              <Label>Timeframe ของแท่งเทียน <span className="text-muted-foreground">{plan.tfs.length} ค่า</span></Label>
              <div className="grid grid-cols-8 gap-1">
                {FX_LAB_TFS.map((tf) => {
                  const on = (plan.tfs as string[]).includes(tf);
                  return (
                    <button key={tf} type="button" aria-pressed={on} onClick={() => set({ tfs: FX_LAB_TFS.filter((t) => (t === tf ? !on : (plan.tfs as string[]).includes(t))) })}
                      className={cn("h-8 border text-[11px] font-medium tabular-nums transition-colors", on ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>{tf}</button>
                  );
                })}
              </div>
              <div className="flex flex-wrap gap-1">
                <Chip onClick={() => set({ tfs: ["15m", "30m", "1h"] })}>สั้น 15m·30m·1h</Chip>
                <Chip onClick={() => set({ tfs: ["1h", "4h", "1d"] })}>กลาง 1h·4h·1d</Chip>
                <Chip onClick={() => set({ tfs: ["1h", "2h", "4h", "1d", "1w"] })} title="timeframe ตั้งแต่ 1h ขึ้นไปสร้างจากแท่ง 1h ชุดเดียวกัน จึงใช้โควตาเท่ากับ 1h อย่างเดียว">จากแท่ง 1h ทั้งหมด</Chip>
                <Chip onClick={() => set({ tfs: [] })}>ล้าง</Chip>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>ระยะเวลา <span className="text-muted-foreground">{plan.period === "custom" ? "ช่วงวันที่" : "ย้อนหลังถึงปัจจุบัน"}</span></Label>
              <div className="flex flex-wrap gap-1">
                {FX_PERIODS.map((x) => <Chip key={x.id} on={plan.period === x.id} onClick={() => set({ period: x.id })}>{x.label}</Chip>)}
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

            <label className="flex cursor-pointer items-start gap-3 border px-2.5 py-2">
              <Switch checked={plan.offline} onChange={(offline) => set({ offline })} aria-label="ใช้เฉพาะข้อมูลในเครื่อง" className="mt-0.5" />
              <span className="text-[11px] leading-snug"><span className="flex items-center gap-1 font-medium"><HardDrives size={13} /> ใช้เฉพาะข้อมูลในเครื่อง</span>
                <span className="text-[10px] text-muted-foreground">ไม่ดึงข้อมูลเพิ่มและไม่ใช้โควตาเลย · ชุดที่ในเครื่องมีไม่ถึงช่วงที่เลือกจะรันเท่าที่มี ชุดที่ไม่มีข้อมูลจะรันไม่ได้</span></span>
            </label>

            {mounted && size.sets.length > 0 && (
              <div className="space-y-1 border-l-2 border-primary/50 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
                <p className="flex items-start gap-1 tabular-nums"><HardDrives size={12} className="mt-px shrink-0" />
                  <span>
                    รวมประมาณ {fmtCompact(size.bars)} แท่ง จากข้อมูล {size.blocks} ชุด (คู่เงิน × แท่งฐาน) ·{" "}
                    {size.credits === 0
                      ? <b className="text-foreground">ในเครื่องมีครบแล้ว ไม่ใช้โควตา</b>
                      : plan.offline
                        ? <span className="text-warn">ในเครื่องยังไม่ครบ {size.lacking} ชุด — จะรันเท่าที่มี</span>
                        : <>ในเครื่องยังไม่ครบ {size.lacking} ชุด ต้องดึงเพิ่มประมาณ <b className={shortOfCredits ? "text-down" : "text-foreground"}>{size.credits} ครั้ง</b></>}
                  </span></p>
                <p>timeframe 2h · 4h · 1d · 1w สร้างจากแท่ง 1h และตัวกรองเทรนด์ใหญ่ก็ใช้แท่ง 1h — หลาย timeframe ของคู่เงินเดียวจึงดึงครั้งเดียว · ข้อมูลที่ดึงแล้วเก็บในเครื่อง รอบหน้าดึงเฉพาะแท่งใหม่</p>
                {cutSets > 0 && <p className="text-warn">{cutSets} ชุดยาวเกิน {FX_LAB_MAX_BASE.toLocaleString()} แท่งฐาน — ใช้ช่วงล่าสุดเท่าที่เพดานให้ (เช่น 5m ราว 6 เดือน, 15m ราว 1 ปีครึ่ง)</p>}
              </div>
            )}
          </Step>

          <Step n={2} title="กลยุทธ์ที่จะทดสอบ" open={open === 2} onToggle={() => setOpen(open === 2 ? null : 2)}
            summary={<><b className="text-foreground">{size.strategies.length} กลยุทธ์</b> · {plan.pick === "custom"
              ? (size.strategies.slice(0, 2).map(nameOf).join(", ") || "ยังไม่ได้เลือก") + (size.strategies.length > 2 ? ` +${size.strategies.length - 2}` : "")
              : `กลุ่ม${scopeLabel(plan.scope)}`}</>}>
            <Segmented<FxLabPlan["pick"]> size="sm" value={plan.pick} onChange={(pick) => set({ pick })}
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
                        <button type="button" onClick={() => tune(id)} title="ตั้งค่า indicator นี้ที่หน้ากราฟ Forex" aria-label={`ตั้งค่า ${nameOf(id)}`}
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
                  {favorites.some(fxUsable) && <Chip onClick={() => set({ ids: favorites.filter((id) => fxUsable(id) && !!getIndicator(id)) })}>★ โปรด {favorites.filter(fxUsable).length}</Chip>}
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
                <p>ค่าตั้งตามหน้ากราฟ Forex: {settingsText(config)} · พารามิเตอร์ของแต่ละ indicator ตามที่ปรับไว้ที่นั่น{plan.pick === "custom" && " (กด ⚙ เพื่อไปปรับ)"}</p>
              )}
              <p>
                ต้นทุนคิดเป็น spread ของแต่ละคู่เงินตามที่ตั้งไว้ที่หน้ากราฟ Forex
                {plan.coins.length > 0 && <> ({plan.coins.slice(0, 4).map((c) => `${fxSymbol(c)} ${spreadOf(c)}`).join(" · ")}{plan.coins.length > 4 && " …"} pip ต่อรอบ)</>}
                {" "}· ยังไม่รวม swap
              </p>
              <p>ใช้ได้ {all.length} indicator — ตัวที่ต้องใช้ volume ไม่อยู่ในรายการ เพราะตลาด forex ไม่มี volume กลาง · กลยุทธ์ที่ “ออกเอง” ใช้ทิศทางและจุดออกของตัวเอง</p>
            </div>
          </Step>

          <Step n={3} optional title="ตัวกรองเทรนด์ใหญ่" open={open === 3} onToggle={() => setOpen(open === 3 ? null : 3)}
            summary={plan.filterOn
              ? <><b className="text-foreground">{plan.filters.length} ตัวกรอง × {plan.htfTfs.length} TF</b> ({FX_HTF.filter((t) => plan.htfTfs.includes(t)).map((t) => HTF_LABELS[t]).join(" · ") || "—"}) เทียบกับไม่กรอง</>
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
                    <Chip on={plan.filters.length === FX_REC_FILTERS.length && FX_REC_FILTERS.every((x) => plan.filters.includes(x))} onClick={() => set({ filters: FX_REC_FILTERS })}>แนะนำ {FX_REC_FILTERS.length}</Chip>
                    <Chip on={plan.filters.length === all.length} onClick={() => set({ filters: all.map((d) => d.id) })}>ทั้งหมด {all.length}</Chip>
                    <Chip dashed onClick={() => setPicker("filters")}><Plus size={11} /> เลือกเอง…</Chip>
                    {plan.filters.length > 0 && <Chip onClick={() => set({ filters: [] })}>ล้าง</Chip>}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {plan.filters.slice(0, 10).map((id) => (
                      <span key={id} className="inline-flex h-6 items-center gap-1 border bg-background pl-1.5 text-[10px]">
                        {nameOf(id)}{htfBest(id) && FX_HTF.includes(htfBest(id)!) && <span className="text-[9px] text-warn">★{HTF_LABELS[htfBest(id)!]}</span>}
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
                  <Label>Timeframe ของตัวกรอง <span className="text-muted-foreground">ต้องใหญ่กว่าแท่งเทียนที่ทดสอบ</span></Label>
                  <div className="grid grid-cols-3 gap-1">
                    {FX_HTF.map((t) => {
                      const on = plan.htfTfs.includes(t);
                      return (
                        <button key={t} type="button" aria-pressed={on} onClick={() => set({ htfTfs: FX_HTF.filter((x) => (x === t ? !on : plan.htfTfs.includes(x))) })}
                          className={cn("h-8 border text-[11px] font-medium", on ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                          {HTF_LABELS[t]}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {noFilterSets > 0 && <p className="text-[10px] text-warn">{noFilterSets} ชุดข้อมูลไม่มีตัวกรองที่ใช้ได้ (TF ไม่เล็กกว่าตัวกรอง) — ชุดนั้นรันแบบไม่กรองอย่างเดียว</p>}
                <p className="border-l-2 border-primary/50 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
                  ตัวกรองให้เปิดไม้ได้เฉพาะฝั่งเดียวกับทิศของมันบน timeframe ใหญ่ · ใช้เฉพาะแท่ง timeframe ใหญ่ที่ปิดแล้ว · แท่งของตัวกรองสร้างจากแท่ง 1h โดยตัดวันที่ 17:00 นิวยอร์ก ·
                  พารามิเตอร์ของตัวกรองตามที่ตั้งไว้ที่หน้ากราฟ Forex · ★ = timeframe ที่ตัวกรองนั้นทำได้ดีบนคริปโต ยังไม่ได้วัดบน forex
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
                  [ ] = ค่าที่ตั้งไว้ตอนนี้ (รันด้วยเสมอเพื่อใช้เทียบ) · สวิตช์และตัวเลือกแบบรายการคงตามที่ตั้งไว้ · ชุดที่ indicator บอกว่าใช้ไม่ได้ถูกข้าม ·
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
                <span className="text-[10px] text-muted-foreground">ระยะคิดจากความผันผวนของราคา (ATR) จึงพอดีกับคู่เงินและ timeframe นั้น · เป้ากำไรไม่ต่ำกว่าระยะ SL · จำนวนรอบจะคูณขึ้นตามนี้</span></span>
            </label>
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
                    {size.strategies.length - stopStrategies.length} จาก {size.strategies.length} กลยุทธ์ “ออกเอง” (ใช้จุดออกของตัวเอง) — ขั้นนี้ไม่มีผลกับกลยุทธ์นั้น
                  </p>
                )}
                <p className="border-l-2 border-primary/50 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
                  แบบ % ใช้ค่ากลางของ ATR(14) เทียบราคาของชุดข้อมูลนั้น · SL / TP ที่ตั้งไว้ตอนนี้รันด้วยเสมอเพื่อใช้เทียบ · Trailing Stop spread และทิศทาง คงตามที่ตั้งไว้ที่หน้ากราฟ Forex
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
              <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground">
                <span className="flex items-center gap-1"><Clock size={11} className="shrink-0" /> ประมาณ {fmtDur(fxEstimateSeconds(size, workSpeed, plan.offline))}</span>
                <span className={cn("flex items-center gap-1", shortOfCredits && "text-down")}>
                  {fetching ? <CloudArrowDown size={11} className="shrink-0" /> : <HardDrives size={11} className="shrink-0" />}
                  {fetching ? <>ดึงข้อมูลประมาณ <b className={shortOfCredits ? undefined : "text-foreground"}>{size.credits} ครั้ง</b></> : plan.offline && size.credits > 0 ? "ใช้เฉพาะข้อมูลในเครื่อง (ยังไม่ครบ)" : "ใช้ข้อมูลในเครื่อง ไม่ใช้โควตา"}
                </span>
                <QuotaMeter usage={usage} />
              </p>
            )}
            {shortOfCredits && !running && (
              <p className="mt-1 flex gap-1 text-[10px] text-down"><Warning size={12} className="shrink-0" /> โควตาที่เหลือวันนี้ ({creditsLeft}) ไม่พอ — รอบจะหยุดเมื่อโควตาหมด แล้วรันต่อได้หลัง 07:00 น.</p>
            )}
            {fetching && size.credits > 8 && !running && !shortOfCredits && (
              <p className="mt-1 flex gap-1 text-[10px] text-muted-foreground"><Clock size={12} className="shrink-0" /> ผู้ให้ข้อมูลจำกัด 8 ครั้งต่อนาที — การดึงใช้เวลาราว {Math.ceil(size.credits / 8)} นาที ระหว่างนั้นการแจ้งเตือน Forex ที่ครบรอบอาจตรวจช้าไปหนึ่งนาที</p>
            )}
            {running ? (
              <Button variant="destructive" size="lg" className="mt-2 h-11 w-full text-sm" onClick={stopFxLabRun}>
                <Stop size={14} weight="fill" /> หยุด (เสร็จแล้ว {lab.run!.datasets.filter((d) => d.status !== "pending").length}/{lab.run!.datasets.length} ชุด)
              </Button>
            ) : (
              <Button size="lg" className="mt-2 h-11 w-full text-sm" disabled={!ready} onClick={() => void start()}>
                <Play size={14} weight="fill" /> {fetching ? `ดึงข้อมูล ${size.credits} ครั้ง แล้วรัน ${size.runs.toLocaleString()} รอบ` : `รัน ${size.runs.toLocaleString()} รอบ`}
              </Button>
            )}
            {tooBig && (
              <p className="mt-1 flex gap-1 text-[10px] text-warn"><Warning size={12} className="shrink-0" />
                ชุดข้อมูลหนึ่งมี {size.setRuns.toLocaleString()} รอบ เกิน {FX_LAB_MAX_SET_RUNS.toLocaleString()} — ลดจำนวนกลยุทธ์ ระดับความละเอียดของขั้น 4 / 5 หรือตัวกรอง</p>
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
                {run.window && <>ช่วง {fmtDate(run.window.start, true)} → {fmtDate(run.window.end, true)} ({fmtDays(run.window.end - run.window.start)})</>}
                {" · "}{run.runs.toLocaleString()} รอบ · {settingsText(run.config)} · spread ตามคู่เงิน
                {run.plan.offline && " · ใช้เฉพาะข้อมูลในเครื่อง"}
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
                          ? lab.progress
                            ? lab.progress.waiting ? `โควตานาทีนี้หมด — รอแล้วดึง ${fxSetLabel(run.datasets[lab.progress.index])} ต่อเอง`
                              : `กำลัง${lab.progress.stage === "run" ? "รัน" : plan.offline || run.plan.offline ? "อ่าน" : "เตรียมข้อมูล"} ${fxSetLabel(run.datasets[lab.progress.index])}`
                            : "กำลังเริ่ม…"
                          : `หยุดไว้ — เหลือ ${leftSets} ชุดข้อมูล`}
                      </span>
                    </span>
                    <span className="shrink-0 text-muted-foreground">{Math.round(prog.ratio * 100)}%{live && lab.credits > 0 && ` · ดึงไปแล้ว ${lab.credits} ครั้ง`}</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary transition-[width]" style={{ width: `${Math.round(prog.ratio * 100)}%` }} /></div>
                </>
              )}

              <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
                {run.datasets.map((d, i) => {
                  const cur = live && lab.progress?.index === i ? lab.progress : null;
                  return (
                    <span key={d.key} title={d.error ?? (d.spread !== undefined ? `ต้นทุน ${d.spread} pip ต่อรอบ` : undefined)}
                      className={cn("inline-flex h-6 items-center gap-1 border px-1.5 text-[10px] tabular-nums",
                        d.status === "done" ? "border-up/40" : d.status === "error" ? "border-down/50 text-down" : cur ? "border-primary" : "text-muted-foreground")}>
                      {d.status === "done" ? <Check size={10} className="text-up" /> : d.status === "error" ? <Warning size={10} /> : cur ? <CircleNotch size={10} className="animate-spin" /> : null}
                      {fxSetLabel(d)}
                      {cur && (
                        <span className="text-muted-foreground">
                          {cur.stage === "run" ? `รัน ${Math.round((cur.done / Math.max(1, cur.total)) * 100)}%` : cur.waiting ? "รอโควตา" : `${fmtCompact(cur.loaded)} แท่ง`}
                        </span>
                      )}
                    </span>
                  );
                })}
              </div>
              {failedSets.length > 0 && (
                <p className="text-[10px] leading-snug text-down">
                  รันไม่ได้ {failedSets.length} ชุด: {failedSets.slice(0, 3).map((d) => `${fxSetLabel(d)} (${d.error})`).join(" · ")}{failedSets.length > 3 && " …"}
                </p>
              )}
              {lab.error && lab.run?.id === run.id && <p className="text-[10px] text-warn">{lab.error}</p>}
              <div className="flex flex-wrap gap-1.5">
                {interrupted && (
                  <Button size="lg" disabled={running} onClick={() => void resume()}><Play size={13} weight="fill" /> รันต่อ ({leftSets} ชุดที่เหลือ)</Button>
                )}
                {!interrupted && !live && failedSets.length > 0 && (
                  <Button variant="outline" size="lg" disabled={running} onClick={() => void resume()}><Play size={13} weight="fill" /> ลองชุดที่ผิดพลาดอีกครั้ง</Button>
                )}
                <Button variant="outline" size="lg" onClick={() => { setPlan(cleanFxPlan(run.plan)); setOpen(null); }}>ใช้แผนของรอบนี้</Button>
              </div>
            </section>
          )}

          {mounted && !run && (
            <section className="space-y-3 border bg-card p-4 text-[11px] leading-relaxed">
              <h2 className="text-xs font-semibold">ผลการทดสอบจะแสดงตรงนี้</h2>
              <p className="text-muted-foreground">
                จัดอันดับเร็ว ๆ: กดชุดสำเร็จ <b className="text-foreground">“จัดอันดับทุกกลยุทธ์บนกราฟนี้”</b> แล้วกดรัน — ได้อันดับของทุกกลยุทธ์บนคู่เงิน + timeframe เดียวกับหน้ากราฟ Forex
              </p>
              <p className="text-muted-foreground">จะทดสอบกว้างกว่านั้น ตั้งแผนทางซ้าย: ข้อมูล (หลายคู่เงิน / หลาย timeframe) → กลยุทธ์ → ตัวกรองเทรนด์ใหญ่ → ลองค่าพารามิเตอร์ → ลอง Stop Loss / Take Profit ผลสรุปเป็นมุมมอง:</p>
              <ul className="space-y-1.5">
                <li><b>อันดับ</b> — ทุกกลยุทธ์เรียงจากดีสุด เลือกเรียงตามกำไร อัตราชนะ Profit Factor Drawdown Sharpe หรือจำนวนเทรด</li>
                <li><b>กลยุทธ์</b> — ค่าเฉลี่ยทุกชุดข้อมูล พร้อมจำนวนชุดที่มีกำไร และชุดที่แย่สุด (เมื่อทดสอบหลายชุด)</li>
                <li><b>คู่เงิน × TF</b> — ตารางสี ดูทันทีว่าคู่เงิน / timeframe ไหนได้ผล (เมื่อทดสอบหลายชุด)</li>
                <li><b>ตัวกรอง</b> — ตัวกรอง + timeframe ไหนเพิ่มกำไรมากสุด (เมื่อเปิดขั้นที่ 3)</li>
                <li><b>ค่าที่ลอง</b> — ค่าพารามิเตอร์แต่ละค่า และ SL / TP แต่ละชุด ได้ผลอย่างไร ทั้งช่วงหาค่าและช่วงตรวจ (เมื่อเปิดขั้นที่ 4 / 5)</li>
              </ul>
              <p className="text-muted-foreground">
                การเปิดหน้านี้และการตั้งแผนไม่ใช้โควตาข้อมูล — ปุ่มรันบอกก่อนว่าต้องดึงเพิ่มกี่ครั้ง และดึงเมื่อกดเท่านั้น ·
                แตะแถวของผลเพื่อดูกราฟ จุดเข้า-ออก และสรุป · กด <BookmarkSimple size={12} className="inline align-[-2px]" /> เพื่อบันทึกผลนั้นไปเทียบกันที่ “ที่บันทึกไว้”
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
            <LabWordsProvider value={WORDS}>
              <ResultsView key={run.id} run={run} sum={summary} onSaveMany={(refs) => void saveRows(refs)}
                act={{ onOpen: (ref) => setViewing(ref), onSave: (ref) => void saveRows([ref]), isSaved, busy: !!saving }} />
            </LabWordsProvider>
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
              viewSetup.dataset.spread !== undefined && `ต้นทุน ${viewSetup.dataset.spread} pip ต่อรอบ`,
              viewRow?.a && viewRow.b && `ช่วงหาค่า ${fmtPct(viewRow.a.ret, 1)} → ช่วงตรวจ ${fmtPct(viewRow.b.ret, 1)}`,
            ].filter(Boolean).join(" · ")
          : undefined}
      >
        {viewSetup && viewing && run && (
          <BacktestView
            key={setupId(viewSetup.view)}
            setup={viewSetup.view}
            load={fxLoadBacktest}
            priceDigits={fxPair(viewSetup.symbol)?.digits}
            actions={(loaded) => {
              const saved = savedKeys.has(viewSetup.savedKey);
              return (
                <>
                  <Button size="lg" disabled={!loaded || !!saving}
                    title={saved ? "บันทึกผลล่าสุดทับรายการเดิมใน “ที่บันทึกไว้”" : "บันทึกกลยุทธ์ ค่าที่ตั้ง และผลนี้ ไปที่ “ที่บันทึกไว้”"}
                    onClick={() => {
                      if (!loaded) return;
                      saveFxRow(run, viewing, new AbortController().signal, loaded)
                        .then(() => { refreshSaved(); setSaveNote({ saved: 1, failed: 0 }); })
                        .catch((err) => setError(`บันทึกไม่สำเร็จ: ${err instanceof Error ? err.message : String(err)}`));
                    }}>
                    <BookmarkSimple size={14} weight={saved ? "fill" : "regular"} /> {saved ? "บันทึกแล้ว" : "บันทึกผลนี้"}
                  </Button>
                  <Button variant="outline" size="lg" onClick={() => openOnChart(viewing)} title="เปิดที่หน้ากราฟ Forex เพื่อปรับค่า หรือให้ server เฝ้าและแจ้งเตือน">
                    <ChartLine size={14} /> เปิดที่กราฟ Forex
                  </Button>
                </>
              );
            }}
          />
        )}
      </Sheet>

      <FxIndicatorSheet open={picker === "strategies"} onClose={() => setPicker(null)} title="Indicator ที่จะทดสอบ"
        selected={plan.ids} onPick={(id) => set({ ids: toggle(plan.ids, id) })} />
      <FxIndicatorSheet open={picker === "filters"} onClose={() => setPicker(null)} title="Indicator ที่ใช้เป็นตัวกรองเทรนด์ใหญ่"
        selected={plan.filters} onPick={(id) => set({ filters: toggle(plan.filters, id) })} />
    </div>
  );
}
