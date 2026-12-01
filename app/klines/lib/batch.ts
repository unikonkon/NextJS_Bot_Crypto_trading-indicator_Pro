"use client";

/**
 * Loaders shared by batch runs (the test lab): stored CSV files and the higher-timeframe bars of the trend filter.
 * The higher-timeframe bars are kept for the page's lifetime so every dataset of a run — and a later run — reuses them.
 */
import type { CsvFileInfo } from "@/app/api/dataShowUI/route";
import { INTERVAL_MINUTES, type Interval, type KlineData } from "@/lib/types/kline";
import type { HtfInterval } from "@/lib/engine/types";
import { fetchKlinesRange, normalizeKlines, parseCsv } from "./kline-fetch";

/** Bar length of a file in minutes (from its name; 0 when unknown) */
export function fileTfMinutes(f: Pick<CsvFileInfo, "interval">): number {
  return f.interval ? INTERVAL_MINUTES[f.interval as Interval] ?? 0 : 0;
}

const htfCache = new Map<string, Promise<KlineData[]>>();

/** Bars of a CSV file in app/getData/data/dataShowUI (not kept: a run reads each file once and files can be large) */
export async function loadCsvFile(file: string, signal?: AbortSignal): Promise<KlineData[]> {
  const r = await fetch(`/api/dataShowUI?file=${encodeURIComponent(file)}`, { signal });
  if (!r.ok) throw new Error(`โหลด ${file} ไม่ได้ (HTTP ${r.status})`);
  return normalizeKlines(parseCsv(await r.text()));
}

/** Higher-timeframe bars of `symbol` covering [from, end] — a download that already covers the range is reused */
export function loadHtfBars(symbol: string, interval: HtfInterval, from: number, end: number): Promise<KlineData[]> {
  for (const [k, p] of htfCache) {
    const [s, i, f, e] = k.split("|");
    if (s === symbol && i === interval && +f <= from && +e >= end) return p;
  }
  const key = `${symbol}|${interval}|${from}|${end}`;
  // Never aborted midway: other datasets (and later runs) share the download
  const p = fetchKlinesRange(symbol, interval, from, end, new AbortController().signal);
  p.catch(() => htfCache.delete(key));
  htfCache.set(key, p);
  return p;
}
