"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { INTERVAL_MINUTES, type Interval, type KlineData } from "@/lib/types/kline";
import type { CsvFileInfo } from "@/app/api/dataShowUI/route";
import { fetchKlinesRange, fetchLatestKlines, normalizeKlines, parseCsv } from "./kline-fetch";
import { appendStored, isKeepEnabled, loadLatestStored, loadRangeStored, onStoreError, type StoreUse } from "./kline-store";
import { fmtDate } from "./format";

export { fetchKlinesRange, fetchLatestKlines, normalizeKlines, parseCsv };

export type DataSource =
  | { kind: "latest"; limit: number }
  /** `toNow`: loaded up to the present (a quick range), not to a fixed end */
  | { kind: "range"; start: number; end: number; toNow?: boolean }
  | { kind: "csv"; file: string };

/** Bars from a loader, optionally with how much of them came from the local database */
type Loaded = KlineData[] | { rows: KlineData[]; use: StoreUse };

/** The market a load belongs to (null for a file) */
type Market = { symbol: string; interval: Interval } | null;

/** The bars run up to the present, so they are kept up to date while the page is open */
const followsNow = (src: DataSource) => src.kind === "latest" || (src.kind === "range" && !!src.toNow);

const SEC = 1000;
/** Longest wait between two updates: on long timeframes the bar in progress still moves */
const MAX_WAIT = 10 * 60 * SEC;
/** Longest wait before trying again after a failed update, or when a closed bar has no successor yet */
const MAX_RETRY_WAIT = 5 * 60 * SEC;
/** Coming back to the page sooner than this after an update does not ask again */
const MIN_AGE = 10 * SEC;
/** While the page stays open, new bars go to the local database this often (and whenever the page is left) */
const SAVE_EVERY = 5 * 60 * SEC;
/** Further behind than this (bars), an update goes through a normal load */
const MAX_CATCH_UP = 1000;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Time until the next update: just after the bar in progress closes, sooner after a failure */
function nextWait(last: KlineData | undefined, failures: number): number {
  if (failures > 0) return clamp(10 * SEC * 2 ** (failures - 1), 0, MAX_RETRY_WAIT);
  if (!last) return 60 * SEC;
  const left = last.closeTime + 1 - Date.now();
  // Closed, but no new bar yet: a quiet or halted pair → ask less and less often
  return left > 0 ? Math.min(left + 2 * SEC, MAX_WAIT) : clamp(-left, 10 * SEC, MAX_RETRY_WAIT);
}

const staleText = (reason: string, rows: KlineData[]) =>
  `อัปเดตข้อมูลไม่สำเร็จ (${reason}) — แสดงข้อมูลถึง ${fmtDate(rows[rows.length - 1].openTime, true)} · จะลองใหม่ให้เอง`;

export function useKlineData() {
  const [klines, setKlines] = useState<KlineData[]>([]);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<DataSource | null>(null);
  /** The market of the bars on screen (null = a file, or nothing yet) */
  const [market, setMarket] = useState<Market>(null);
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);
  const [csvFiles, setCsvFiles] = useState<CsvFileInfo[]>([]);
  /** How the bars on screen were obtained when the local database was used (null = plain download / file) */
  const [storeUse, setStoreUse] = useState<StoreUse | null>(null);
  /** Changes with every load, not when newer bars are added to it (0 = nothing loaded) */
  const [dataId, setDataId] = useState(0);
  /** Bars are on screen and newer ones are being downloaded */
  const [updating, setUpdating] = useState(false);
  /** The last update failed: the bars on screen do not reach the present */
  const [stale, setStale] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const updateRef = useRef<AbortController | null>(null);
  /** What was asked for last, and what is on screen — read by the updates, which run outside React's flow */
  const wantedRef = useRef<{ src: DataSource; done: boolean; again: () => Promise<void> } | null>(null);
  const shownRef = useRef<{ src: DataSource; market: Market; rows: KlineData[]; at: number } | null>(null);
  const failuresRef = useRef(0);
  const staleErrorRef = useRef<string | null>(null);
  const unsavedRef = useRef<{ symbol: string; interval: Interval; rows: KlineData[] } | null>(null);
  const savedAtRef = useRef(0);

  /** Hand the bars collected by the updates to the local database */
  const saveUpdates = useCallback(() => {
    const u = unsavedRef.current;
    unsavedRef.current = null;
    savedAtRef.current = Date.now();
    if (u && isKeepEnabled()) appendStored(u.symbol, u.interval, u.rows);
  }, []);

  useEffect(() => {
    fetch("/api/dataShowUI")
      .then((r) => r.json())
      .then((f: unknown) => setCsvFiles(Array.isArray(f) ? (f as CsvFileInfo[]) : []))
      .catch(() => setCsvFiles([]));
  }, []);

  // Bars are stored after they are shown — a failure there (quota full…) arrives separately
  useEffect(() => onStoreError(setError), []);

  const run = useCallback(async (
    src: DataSource, market: Market, task: (signal: AbortSignal, onCached: (rows: KlineData[]) => void) => Promise<Loaded>, again: () => Promise<void>,
  ) => {
    abortRef.current?.abort();
    updateRef.current?.abort();
    saveUpdates();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const wanted = { src, done: false, again };
    wantedRef.current = wanted;
    let shown = false;
    const show = (rows: KlineData[], at: number) => {
      setKlines(rows);
      setSource(src);
      setMarket(market);
      shownRef.current = { src, market, rows, at };
      if (!shown) setDataId((n) => n + 1);
      shown = true;
    };
    setLoading(true);
    setUpdating(false);
    setError(null);
    setProgress(null);
    try {
      const out = await task(ctrl.signal, (rows) => {
        if (ctrl.signal.aborted || rows.length === 0) return;
        show(rows, 0);
        setStoreUse(null);
        setLoading(false);
        setUpdating(true);
      });
      if (ctrl.signal.aborted) return;
      const use = Array.isArray(out) ? null : out.use;
      const rows = Array.isArray(out) ? normalizeKlines(out) : out.rows;
      if (rows.length === 0) throw new Error("ไม่พบข้อมูลในช่วงที่เลือก");
      show(rows, use?.stale ? 0 : Date.now());
      setLoadedAt(new Date());
      setStoreUse(use);
      setStale(!!use?.stale);
      wanted.done = true;
      failuresRef.current = use?.stale ? 1 : 0;
      // Offline / exchange unreachable: the stored bars are still usable, just not up to date
      if (use?.stale) {
        staleErrorRef.current = staleText(use.stale, rows);
        setError(staleErrorRef.current);
      }
    } catch (err) {
      if (!ctrl.signal.aborted) {
        failuresRef.current++;
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (abortRef.current === ctrl) {
        setLoading(false);
        setUpdating(false);
        setProgress(null);
        abortRef.current = null;
      }
    }
  }, [saveUpdates]);

  /** Latest N bars. N > 1000 pages backwards with endTime. */
  const loadLatest = useCallback(function load(symbol: string, interval: Interval, limit: number): Promise<void> {
    return run({ kind: "latest", limit }, { symbol, interval }, (signal, onCached) => (isKeepEnabled()
      ? loadLatestStored(symbol, interval, limit, signal, setProgress, onCached)
      : fetchLatestKlines(symbol, interval, limit, signal, setProgress)), () => load(symbol, interval, limit));
  }, [run]);

  /** Every bar between start and end, paging forwards (`toNow`: the end is the present) */
  const loadRange = useCallback(function load(symbol: string, interval: Interval, start: number, end: number, toNow = false): Promise<void> {
    return run({ kind: "range", start, end, toNow }, { symbol, interval }, (signal, onCached) => (isKeepEnabled()
      ? loadRangeStored(symbol, interval, start, end, signal, setProgress, { onCached })
      : fetchKlinesRange(symbol, interval, start, end, signal, setProgress)), () => load(symbol, interval, start, toNow ? Date.now() : end, toNow));
  }, [run]);

  const loadCsv = useCallback((file: string) =>
    run({ kind: "csv", file }, null, async (signal) => {
      const res = await fetch(`/api/dataShowUI?file=${encodeURIComponent(file)}`, { signal });
      if (!res.ok) throw new Error(res.status === 404 ? `ไม่พบไฟล์ ${file} แล้ว` : `โหลดไฟล์ ${file} ไม่ได้ (HTTP ${res.status})`);
      return parseCsv(await res.text());
    }, async () => {}), [run]);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    wantedRef.current = null; // stopped on purpose — not to be retried
  }, []);

  // ─── Keeping the bars up to date while the page is open ───
  /** Add what is new since the last bar on screen (a load that failed before is tried again) */
  const update = useCallback(async () => {
    if (abortRef.current || updateRef.current) return;
    const wanted = wantedRef.current;
    if (wanted && !wanted.done) {
      if (followsNow(wanted.src)) await wanted.again();
      return;
    }
    const cur = shownRef.current;
    if (!cur?.market || !followsNow(cur.src) || Date.now() - cur.at < MIN_AGE) return;
    const { symbol, interval } = cur.market;
    const last = cur.rows[cur.rows.length - 1];
    const tfMs = INTERVAL_MINUTES[interval] * 60_000;
    if (wanted && (Date.now() - last.openTime) / tfMs > MAX_CATCH_UP) { await wanted.again(); return; }

    const ctrl = new AbortController();
    updateRef.current = ctrl;
    setUpdating(true);
    try {
      // From the last bar on: it was still forming
      const got = await fetchKlinesRange(symbol, interval, last.openTime, Date.now() + tfMs, ctrl.signal);
      if (ctrl.signal.aborted) return;
      const fresh = normalizeKlines(got).filter((k) => k.openTime >= last.openTime);
      if (fresh.length === 0) throw new Error("ไม่ได้รับแท่งใหม่");
      const rows = cur.rows.slice(0, -1).concat(fresh);
      setKlines(rows);
      shownRef.current = { ...cur, rows, at: Date.now() };
      setLoadedAt(new Date());
      setStale(false);
      failuresRef.current = 0;
      const old = staleErrorRef.current;
      staleErrorRef.current = null;
      if (old) setError((e) => (e === old ? null : e));

      const from = fresh[0].openTime;
      const u = unsavedRef.current;
      unsavedRef.current = { symbol, interval, rows: [...(u?.rows ?? []).filter((k) => k.openTime < from), ...fresh] };
      if (Date.now() - savedAtRef.current >= SAVE_EVERY) saveUpdates();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setStale(true);
      // One miss is common right after a phone wakes up — say so only when the retry fails too
      if (++failuresRef.current >= 2) {
        const text = staleText(err instanceof Error ? err.message : String(err), cur.rows);
        const old = staleErrorRef.current;
        staleErrorRef.current = text;
        setError((e) => (e === null || e === old ? text : e));
      }
    } finally {
      if (updateRef.current === ctrl) updateRef.current = null;
      if (!abortRef.current) setUpdating(false);
    }
  }, [saveUpdates]);

  // Only while the page is visible: at every candle close, and right away when the user comes back to it
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let alive = true;
    const plan = () => {
      clearTimeout(timer);
      if (!alive || document.visibilityState === "hidden") return;
      const rows = shownRef.current?.rows;
      timer = setTimeout(now, nextWait(rows?.[rows.length - 1], failuresRef.current));
    };
    const now = () => { void update().finally(plan); };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") { clearTimeout(timer); saveUpdates(); } else now();
    };
    plan();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", now);
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", now);
    };
  }, [update, saveUpdates, dataId, loading, updating]);

  // Leaving for another page of the app
  useEffect(() => () => { updateRef.current?.abort(); updateRef.current = null; saveUpdates(); }, [saveUpdates]);

  /** Download the bars currently loaded (no refetch) */
  const downloadCsv = useCallback((name: string) => {
    if (klines.length === 0) return;
    const header = "OpenTime,Open,High,Low,Close,Volume,CloseTime,QuoteAssetVolume,NumberOfTrades,TakerBuyBaseVolume,TakerBuyQuoteVolume";
    const rows = klines.map((k) =>
      `${new Date(k.openTime).toISOString()},${k.open},${k.high},${k.low},${k.close},${k.volume},${new Date(k.closeTime).toISOString()},${k.quoteAssetVolume},${k.numberOfTrades},${k.takerBuyBaseVolume},${k.takerBuyQuoteVolume}`);
    const blob = new Blob([[header, ...rows].join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name}_${klines.length}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [klines]);

  return { klines, loading, progress, error, setError, source, market, loadedAt, csvFiles, storeUse, dataId, updating, stale, loadLatest, loadRange, loadCsv, cancel, downloadCsv };
}
