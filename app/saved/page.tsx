"use client";

/**
 * /saved — what is kept in this browser: the saved test results (from the chart page and the test lab, one list)
 * and the stored candlestick data. The results are shown here as the best of each indicator; the full list,
 * with every setting and action, is the comparison table on /saved/results.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, BookmarkSimple, CaretRight, ChartLineUp, Database, Flask, Funnel, House, Table, Warning, X } from "@phosphor-icons/react";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { getIndicator, sourceOf } from "@/lib/engine/registry";
import { getDefaultId, listSaved, onSavedChange, setDefaultId, type SavedStrategy } from "@/lib/saved/strategies";
import {
  KEEP_BARS_KEY, clearStoredBars, deleteStoredBars, listStoredBars, requestPersist, storageInfo,
  type StorageInfo, type StoredBarsMeta,
} from "@/app/klines/lib/kline-store";
import { useLocalState } from "@/app/klines/lib/use-local-state";
import { fmtPct, toneClass } from "@/app/klines/lib/format";
import { Sparkline } from "@/app/klines/ui/equity-chart";
import { SourceBadge } from "@/app/klines/ui/indicator-picker";
import { byIndicator, coinOf, dataLabel, filterOf } from "./ui/common";
import { StoredData } from "./ui/stored-data";

type Tab = "results" | "data";

/** Everything this page shows, read from the local database in one go */
interface LocalData {
  items: SavedStrategy[];
  stored: StoredBarsMeta[];
  space: StorageInfo | null;
  defaultId: string | null;
}

const NO_BARS: StoredBarsMeta[] = [];

async function readLocal(): Promise<LocalData> {
  const [items, stored, space] = await Promise.all([listSaved(), listStoredBars(), storageInfo()]);
  return { items, stored, space, defaultId: getDefaultId() };
}

export default function SavedPage() {
  const [db, setDb] = useState<LocalData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keepOn, setKeepOn] = useLocalState(KEEP_BARS_KEY, true);
  const [tab, setTab] = useState<Tab>("results");
  const [persistDenied, setPersistDenied] = useState(false);

  const reload = useCallback(() => readLocal()
    .then((d) => setDb(d))
    .catch((err) => {
      setDb((prev) => prev ?? { items: [], stored: [], space: null, defaultId: null });
      setError(err instanceof Error ? err.message : String(err));
    }), []);

  useEffect(() => {
    const load = () => { void reload(); };
    // /saved?tab=data — the "manage" link of the data sheet on /klines
    void reload().then(() => { if (new URLSearchParams(window.location.search).get("tab") === "data") setTab("data"); });
    // Bars are stored from /klines (possibly in another tab) → refresh when coming back to this one
    window.addEventListener("focus", load);
    const off = onSavedChange(load);
    return () => { window.removeEventListener("focus", load); off(); };
  }, [reload]);

  const list = db?.items ?? null;
  const stored = db?.stored ?? NO_BARS;
  const defaultId = db?.defaultId ?? null;
  const storedCoins = useMemo(() => new Set(stored.map((m) => m.symbol)).size, [stored]);
  const groups = useMemo(() => byIndicator(list ?? []), [list]);
  const startup = list?.find((s) => s.id === defaultId) ?? null;
  const top = groups[0]?.best ?? null;

  /** The tab is part of the address so a refresh (or a shared link) opens the same one */
  const pickTab = (t: Tab) => {
    setTab(t);
    window.history.replaceState(null, "", t === "data" ? "/saved?tab=data" : "/saved");
  };
  const act = (work: Promise<unknown>) => work.then(reload).catch((err) => setError(err instanceof Error ? err.message : String(err)));

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="mx-auto flex max-w-5xl items-center gap-x-3 px-3 py-2 lg:px-4">
          <Link href="/klines" className="flex h-9 items-center gap-1 border px-2.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
            <ArrowLeft size={13} /> กราฟ
          </Link>
          <h1 className="flex min-w-0 items-center gap-1.5 truncate text-sm font-semibold">
            <BookmarkSimple size={15} weight="fill" className="shrink-0 text-primary" /> ที่บันทึกไว้
          </h1>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Link href="/klines/lab" className="inline-flex h-9 items-center gap-1 whitespace-nowrap border px-2.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
              <Flask size={14} /><span className="hidden sm:inline">ห้องทดสอบ</span>
            </Link>
            <Link href="/trading/Binance" className="hidden h-9 items-center whitespace-nowrap border px-2.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground sm:inline-flex">
              Binance Trading
            </Link>
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-4 px-3 py-4 lg:px-4">
        {error && (
          <div className="flex items-start gap-2 border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            <Warning size={14} className="mt-0.5 shrink-0" />
            <span className="flex-1">{error}</span>
            <button type="button" onClick={() => setError(null)} aria-label="ปิด"><X size={14} /></button>
          </div>
        )}

        <Segmented<Tab>
          value={tab}
          onChange={pickTab}
          aria-label="ส่วนของหน้า"
          options={[
            { value: "results", label: <><BookmarkSimple size={14} /> ผลที่บันทึก{list ? ` (${list.length})` : ""}</> },
            { value: "data", label: <><Database size={14} /> ข้อมูลแท่งเทียน{db ? ` (${storedCoins})` : ""}</> },
          ]}
        />

        {tab === "data" && (
          <StoredData
            list={stored}
            space={db?.space ?? null}
            keepOn={keepOn}
            onKeep={setKeepOn}
            onDelete={(symbol, interval) => void act(deleteStoredBars(symbol, interval))}
            onClear={() => void act(clearStoredBars())}
            onPersist={() => void act(requestPersist().then((ok) => setPersistDenied(!ok)))}
            persistDenied={persistDenied}
          />
        )}

        {tab === "results" && (list === null ? (
          <p className="py-10 text-center text-xs text-muted-foreground">กำลังโหลด…</p>
        ) : list.length === 0 ? (
          <div className="grid place-items-center gap-3 border border-dashed px-4 py-12 text-center">
            <BookmarkSimple size={28} className="text-muted-foreground" />
            <div className="space-y-1">
              <p className="text-sm font-semibold">ยังไม่มีผลที่บันทึก</p>
              <p className="mx-auto max-w-md text-[11px] leading-relaxed text-muted-foreground">
                ในห้องทดสอบ กด <BookmarkSimple size={12} className="inline align-[-2px]" /> ที่แถวของผลที่ต้องการเก็บ (หรือเปิดดูกราฟแล้วกด <b className="font-medium text-foreground">บันทึกผลนี้</b>) ·
                ในหน้ากราฟ กดปุ่ม <b className="font-medium text-foreground">บันทึก</b> — ผลทั้งสองทางมาอยู่ในตารางเทียบเดียวกัน
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-1.5">
              <Link href="/klines/lab" className="inline-flex h-9 items-center gap-1.5 bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90">
                <Flask size={14} /> ไปห้องทดสอบ
              </Link>
              <Link href="/klines" className="inline-flex h-9 items-center gap-1.5 border px-3 text-xs font-medium text-muted-foreground hover:text-foreground">
                <ChartLineUp size={14} /> ไปหน้ากราฟ
              </Link>
            </div>
          </div>
        ) : (
          <>
            {/* ═══ The comparison table ═══ */}
            <Link href="/saved/results" className="flex items-center gap-3 border border-primary/50 bg-card px-3 py-3 hover:bg-muted/40">
              <span className="grid size-10 shrink-0 place-items-center bg-primary text-primary-foreground"><Table size={20} /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">ตารางเทียบผลทั้งหมด</span>
                <span className="block text-[11px] leading-snug text-muted-foreground">
                  {list.length} ผล จาก {groups.length} indicator · เรียงและกรองตาม indicator / เหรียญ / timeframe · ดูกราฟ ค่าที่ตั้ง และจัดการแต่ละผลได้ที่นั่น
                </span>
              </span>
              {top && (
                <span className="hidden shrink-0 text-right sm:block">
                  <span className="block text-[10px] text-muted-foreground">ดีที่สุดตอนนี้</span>
                  <span className={cn("block text-sm font-bold tabular-nums", toneClass(top.result.totalReturnPct))}>{fmtPct(top.result.totalReturnPct, 1)}</span>
                </span>
              )}
              <CaretRight size={16} className="shrink-0 text-muted-foreground" />
            </Link>

            {/* ═══ Best of each indicator ═══ */}
            <section className="border bg-card" aria-labelledby="best-title">
              <h2 id="best-title" className="flex items-baseline gap-2 border-b px-3 py-2 text-xs font-semibold">
                ผลดีที่สุดของแต่ละ indicator
                <span className="font-normal text-muted-foreground">แตะเพื่อดูทุกผลของ indicator นั้น</span>
              </h2>
              <ol className="divide-y">
                {groups.map((g, i) => {
                  const def = getIndicator(g.id);
                  const b = g.best;
                  const filter = filterOf(b);
                  return (
                    <li key={g.id}>
                      <Link href={`/saved/results?ind=${encodeURIComponent(g.id)}`} className="flex items-center gap-2.5 px-3 py-2 hover:bg-muted/40">
                        <span className={cn("w-5 shrink-0 text-center text-[11px] tabular-nums", i < 3 ? "font-bold" : "text-muted-foreground")}>{i + 1}</span>
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span className="flex items-center gap-1.5">
                            {def && <SourceBadge source={sourceOf(def)} />}
                            <span className="truncate text-xs font-semibold">{g.name}</span>
                            <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">{g.items.length} ผล</span>
                          </span>
                          <span className="flex flex-wrap items-center gap-x-2 text-[10px] tabular-nums text-muted-foreground">
                            <span className="font-medium text-foreground">{coinOf(b)} {b.interval}</span>
                            <span>{dataLabel(b.data)}</span>
                            {filter && <span className="inline-flex items-center gap-0.5 text-primary"><Funnel size={9} /> {filter}</span>}
                            <span>ชนะ {b.result.winRate.toFixed(0)}% · DD −{b.result.maxDrawdownPct.toFixed(0)}% · {b.result.totalTrades} เทรด</span>
                          </span>
                        </span>
                        <span className="hidden shrink-0 sm:block"><Sparkline values={b.result.spark} width={72} height={22} /></span>
                        <span className={cn("w-16 shrink-0 text-right text-sm font-bold tabular-nums", toneClass(b.result.totalReturnPct))}>{fmtPct(b.result.totalReturnPct, 1)}</span>
                        <CaretRight size={13} className="shrink-0 text-muted-foreground" />
                      </Link>
                    </li>
                  );
                })}
              </ol>
            </section>

            {/* ═══ What /klines opens with ═══ */}
            <section className="border bg-card" aria-labelledby="startup-title">
              <h2 id="startup-title" className="flex items-center gap-1.5 border-b px-3 py-2 text-xs font-semibold">
                <House size={14} /> กลยุทธ์ที่แสดงเมื่อเปิดหน้ากราฟ
              </h2>
              <div className="p-3">
                {startup ? (
                  <div className="flex items-center gap-3 border border-primary/50 bg-muted/30 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold">{startup.name}</p>
                      <p className="truncate text-[10px] tabular-nums text-muted-foreground">
                        {startup.symbol} · {startup.interval} · {dataLabel(startup.data)}
                      </p>
                    </div>
                    <span className={cn("shrink-0 text-sm font-bold tabular-nums", toneClass(startup.result.totalReturnPct))}>{fmtPct(startup.result.totalReturnPct, 1)}</span>
                    <Button variant="outline" size="sm" onClick={() => { setDefaultId(null); setDb((prev) => (prev ? { ...prev, defaultId: null } : prev)); }}>ยกเลิก</Button>
                  </div>
                ) : (
                  <p className="border border-dashed px-3 py-2.5 text-[11px] leading-snug text-muted-foreground">
                    ยังไม่ได้เลือก — หน้ากราฟจะเปิดด้วยค่าที่ใช้ครั้งล่าสุด
                    <span className="mt-0.5 block text-[10px]">เลือกได้ในตารางเทียบ: เปิดแถวของผลที่ต้องการ แล้วกด <b className="font-medium text-foreground">ตั้งเป็นหน้าแรก</b></span>
                  </p>
                )}
              </div>
            </section>
          </>
        ))}

        <p className="text-[10px] leading-relaxed text-muted-foreground">
          ข้อมูลทั้งหมดในหน้านี้เก็บอยู่ในฐานข้อมูลของเบราว์เซอร์เครื่องนี้ (IndexedDB) — ไม่ถูกส่งออกไปที่ใด และจะหายถ้าล้างข้อมูลเว็บไซต์ของเบราว์เซอร์
        </p>
      </main>
    </div>
  );
}
