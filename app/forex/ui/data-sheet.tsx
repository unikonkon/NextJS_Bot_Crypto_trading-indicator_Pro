"use client";

import { useEffect, useState } from "react";
import { ArrowsClockwise, CircleNotch, Gauge, HardDrives, Trash, Warning } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import type { HtfInterval } from "@/lib/engine/types";
import { FX_BASE, FX_TF_MINUTES, type FxTf } from "@/lib/forex/bars";
import { FX_PAIRS, type FxPair } from "@/lib/forex/pairs";
import type { FxDayUsage } from "@/lib/forex/usage";
import { fmtBytes, fmtDate, fmtDays } from "@/app/klines/lib/format";
import { clearFxStore, listFxStore } from "../lib/client";
import { FX_MAX_BASE, fxBarsBetween, fxCalendarMs, fxLack, fxNeeds, type FxBlock, type FxSource } from "../lib/plan";
import type { FxDataInfo } from "../lib/use-fx-data";

const LIMITS = [500, 1000, 2000, 5000, 10_000, 20_000];
/** Quick periods ending now (months back) */
const RANGES: { id: string; label: string; months: number }[] = [
  { id: "1m", label: "1 เดือน", months: 1 },
  { id: "2m", label: "2 เดือน", months: 2 },
  { id: "3m", label: "3 เดือน", months: 3 },
  { id: "6m", label: "6 เดือน", months: 6 },
  { id: "1y", label: "1 ปี", months: 12 },
  { id: "2y", label: "2 ปี", months: 24 },
  { id: "3y", label: "3 ปี", months: 36 },
  { id: "5y", label: "5 ปี", months: 60 },
];
/** One kept candle: five numbers */
const BYTES_PER_ROW = 45;

function monthsAgo(n: number): number {
  const d = new Date();
  d.setMonth(d.getMonth() - n);
  return d.getTime();
}
/** ms → value of <input type="datetime-local"> (local time) */
function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const clock = (ms: number) => new Date(ms).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit", hour12: false });

type Store = (FxBlock & { pair: string; tf: string })[];

// ─── Today's credits ─────────────────────────────────────────
/** "57 / 800" with a bar — how much of today's data allowance is gone */
export function QuotaMeter({ usage, className }: { usage: FxDayUsage | null; className?: string }) {
  const pct = usage ? Math.min(100, (usage.used / usage.limit) * 100) : 0;
  const tone = pct >= 90 ? "bg-down" : pct >= 70 ? "bg-warn" : "bg-primary";
  return (
    <span className={cn("flex items-center gap-1.5 tabular-nums", className)}>
      <Gauge size={13} className="shrink-0 text-muted-foreground" />
      <span className="text-muted-foreground">โควตาวันนี้</span>
      {usage ? (
        <>
          <b className={cn("font-semibold", pct >= 90 ? "text-down" : pct >= 70 ? "text-warn" : "text-foreground")}>{usage.used.toLocaleString()}</b>
          <span className="text-muted-foreground">/ {usage.limit.toLocaleString()}</span>
          <span className="h-1.5 w-12 overflow-hidden rounded-full bg-muted" aria-hidden>
            <span className={cn("block h-full rounded-full", tone)} style={{ width: `${Math.max(pct, usage.used > 0 ? 4 : 0)}%` }} />
          </span>
        </>
      ) : (
        <span className="text-muted-foreground">—</span>
      )}
    </span>
  );
}

function QuotaCard({ usage, busy, error, onSync }: { usage: FxDayUsage | null; busy: boolean; error: string | null; onSync: () => void }) {
  const pct = usage ? Math.min(100, (usage.used / usage.limit) * 100) : 0;
  const tone = pct >= 90 ? "text-down" : pct >= 70 ? "text-warn" : "text-foreground";
  return (
    <section className="space-y-2.5 rounded-lg border px-3 py-3">
      <h3 className="flex items-center gap-1.5 text-[11px] font-semibold"><Gauge size={14} className="text-muted-foreground" /> โควตาดึงข้อมูลวันนี้ (Twelve Data)</h3>
      {usage ? (
        <>
          <p className="flex items-baseline gap-1.5 tabular-nums">
            <b className={cn("text-2xl font-bold leading-none", tone)}>{usage.used.toLocaleString()}</b>
            <span className="text-xs text-muted-foreground">/ {usage.limit.toLocaleString()} ครั้ง</span>
            <span className="ml-auto text-[11px] text-muted-foreground">เหลือ <b className="text-foreground">{Math.max(0, usage.limit - usage.used).toLocaleString()}</b></span>
          </p>
          <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={usage.limit} aria-valuenow={usage.used} aria-label="โควตาที่ใช้ไปวันนี้">
            <div className={cn("h-full rounded-full", pct >= 90 ? "bg-down" : pct >= 70 ? "bg-warn" : "bg-primary")} style={{ width: `${Math.max(pct, usage.used > 0 ? 2 : 0)}%` }} />
          </div>
          <p className="text-[10px] leading-snug text-muted-foreground">
            เริ่มนับใหม่ {clock(usage.resetAt)} น. · จำกัด 8 ครั้งต่อนาที ·{" "}
            {usage.syncedAt
              ? <>ยอดจริงจาก Twelve Data เมื่อ {clock(usage.syncedAt)} น. บวกที่แอปดึงหลังจากนั้น</>
              : <>นับจากที่ server นี้ดึง ทั้งหน้ากราฟและรอบแจ้งเตือน — ถ้าใช้คีย์เดียวกันจากที่อื่นด้วย ให้ตรวจยอดจริง</>}
          </p>
        </>
      ) : (
        <p className="text-[11px] text-muted-foreground">ยังอ่านยอดจาก server ไม่ได้</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={onSync} disabled={busy}>
          {busy ? <CircleNotch size={12} className="animate-spin" /> : <ArrowsClockwise size={12} />} ตรวจยอดจริงกับ Twelve Data
        </Button>
        <span className="text-[10px] text-muted-foreground">ใช้โควตา 1 ครั้ง</span>
      </div>
      {error && <p className="text-[11px] text-down">{error}</p>}
    </section>
  );
}

// ─── The sheet ───────────────────────────────────────────────
interface Props {
  open: boolean;
  onClose: () => void;
  pair: FxPair;
  tf: FxTf;
  source: FxSource;
  /** The big-trend filter in use (its candles are part of what is needed) */
  filter: { interval: HtfInterval; warmBars: number } | null;
  /** Candles on the chart now */
  barCount: number;
  firstTime: number | null;
  lastTime: number | null;
  info: FxDataInfo | null;
  loading: boolean;
  usage: FxDayUsage | null;
  usageBusy: boolean;
  usageError: string | null;
  onSyncUsage: () => void;
  /** Show this on the chart; `fetch`: also get what the device lacks from the provider */
  onApply: (source: FxSource, fetch: boolean) => void;
  /** The candles kept on this device were deleted */
  onCleared: () => void;
}

/** How many candles the chart shows — the latest N or a period — with what it costs to fetch, and today's credits */
export function FxDataSheet(p: Props) {
  const [tab, setTab] = useState<"latest" | "range">(p.source.kind);
  const [limit, setLimit] = useState(p.source.kind === "latest" ? p.source.count : 2000);
  const [preset, setPreset] = useState<string | null>(null);
  const [start, setStart] = useState(() => (p.source.kind === "range" ? toLocalInput(p.source.start) : ""));
  const [end, setEnd] = useState(() => (p.source.kind === "range" && p.source.end !== null ? toLocalInput(p.source.end) : ""));
  // The sheet remounts on every open, so "now" for the estimates is fresh enough
  const [openedAt] = useState(() => Date.now());
  const [store, setStore] = useState<Store | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => {
    let alive = true;
    void listFxStore().then((list) => { if (alive) setStore(list); });
    return () => { alive = false; };
  }, []);

  const base = FX_BASE[p.tf];
  const maxCount = Math.floor(FX_MAX_BASE / base.factor) - (base.factor > 1 ? 1 : 0);

  const startMs = start ? new Date(start).getTime() : NaN;
  const endMs = end ? new Date(end).getTime() : null;
  const rangeOk = Number.isFinite(startMs) && (endMs ?? openedAt) > startMs;
  const candidate: FxSource | null = tab === "latest" ? { kind: "latest", count: limit } : rangeOk ? { kind: "range", start: startMs, end: endMs } : null;

  // What the device lacks for the choice, and what fetching it costs
  const needs = candidate ? fxNeeds(p.tf, candidate, p.filter) : null;
  const blockOf = (tf: string) => store?.find((b) => b.pair === p.pair.id && b.tf === tf) ?? null;
  const lacks = needs && store ? [needs.main, needs.filter].filter((n) => n !== null).map((n) => fxLack(n, blockOf(n.tf), openedAt)) : null;
  const credits = lacks ? lacks.reduce((n, l) => n + l.credits, 0) : null;
  const onDevice = !!store && !!needs && (blockOf(needs.main.tf)?.rows ?? 0) > 0;
  const left = p.usage ? Math.max(0, p.usage.limit - p.usage.used) : null;

  const estBars = rangeOk ? fxBarsBetween(startMs, endMs ?? openedAt, p.tf) : 0;
  const estBase = needs?.main.from !== undefined ? fxBarsBetween(needs.main.from, openedAt, base.tf) : 0;
  const tooMany = tab === "range" && estBase > FX_MAX_BASE;

  const pickPreset = (id: string) => {
    const r = RANGES.find((x) => x.id === id)!;
    setPreset(id);
    setStart(toLocalInput(monthsAgo(r.months)));
    setEnd("");
  };

  const here = (store ?? []).filter((b) => b.pair === p.pair.id).sort((a, b) => FX_TF_MINUTES[a.tf as FxTf] - FX_TF_MINUTES[b.tf as FxTf]);
  const storedPairs = new Set((store ?? []).map((b) => b.pair)).size;
  const storedRows = (store ?? []).reduce((n, b) => n + b.rows, 0);
  const symbolOf = (id: string) => FX_PAIRS.find((x) => x.id === id)?.symbol ?? id;

  const apply = (fetch: boolean) => {
    if (!candidate) return;
    p.onApply(candidate, fetch);
    p.onClose();
  };
  const what = tab === "latest" ? ` ${limit.toLocaleString()} แท่งล่าสุด` : "ช่วงที่เลือก";

  return (
    <Sheet
      open={p.open}
      onClose={p.onClose}
      title="ข้อมูลแท่งเทียน"
      description={`${p.pair.symbol} · ${p.tf}${base.factor > 1 ? ` (สร้างจากแท่ง ${base.tf})` : ""}`}
      footer={p.barCount > 0 && p.firstTime !== null && p.lastTime !== null ? (
        <p className="text-[10px] tabular-nums text-muted-foreground">
          บนกราฟ {p.barCount.toLocaleString()} แท่ง · {fmtDate(p.firstTime, true)} → {fmtDate(p.lastTime, true)}
          {p.info?.savedAt ? ` · ดึงล่าสุด ${fmtDate(p.info.savedAt)}` : ""}
        </p>
      ) : undefined}
    >
      <div className="space-y-4 p-4">
        <Segmented value={tab} onChange={setTab} options={[{ value: "latest", label: "ล่าสุด" }, { value: "range", label: "ช่วงเวลา" }]} />

        {tab === "latest" && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-1.5">
              {LIMITS.map((l) => (
                <button key={l} type="button" onClick={() => setLimit(l)} aria-pressed={limit === l}
                  className={cn("h-10 rounded-md border text-xs font-medium tabular-nums transition-colors", limit === l ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted")}>
                  {l.toLocaleString()}
                </button>
              ))}
            </div>
            <p className="text-[11px] tabular-nums text-muted-foreground">
              ย้อนหลังราว {fmtDays(Math.min(limit, maxCount) * fxCalendarMs(p.tf))} ที่ {p.tf}
              {limit > maxCount && <span className="text-warn"> · {p.tf} แสดงได้สูงสุดราว {maxCount.toLocaleString()} แท่ง เพราะสร้างจากแท่ง {base.tf}</span>}
            </p>
          </div>
        )}

        {tab === "range" && (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <p className="text-[11px] font-medium">ช่วงล่าสุด <span className="font-normal text-muted-foreground">(ถึงปัจจุบัน)</span></p>
              <div className="grid grid-cols-4 gap-1.5">
                {RANGES.map((r) => (
                  <button key={r.id} type="button" onClick={() => pickPreset(r.id)} aria-pressed={preset === r.id}
                    className={cn("h-10 rounded-md border text-xs font-medium transition-colors", preset === r.id ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted")}>
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="block min-w-0 space-y-1">
                <span className="text-[11px] font-medium">เริ่มต้น</span>
                <Input type="datetime-local" value={start} onChange={(e) => { setStart(e.target.value); setPreset(null); }} className="h-10 px-2 text-xs" />
              </label>
              <label className="block min-w-0 space-y-1">
                <span className="text-[11px] font-medium">สิ้นสุด <span className="font-normal text-muted-foreground">(ว่าง = ตอนนี้)</span></span>
                <Input type="datetime-local" value={end} onChange={(e) => { setEnd(e.target.value); setPreset(null); }} className="h-10 px-2 text-xs" />
              </label>
            </div>
            {rangeOk && (
              <p className={cn("flex items-start gap-1 text-[11px] tabular-nums", tooMany ? "text-down" : "text-muted-foreground")}>
                {tooMany && <Warning size={13} className="mt-px shrink-0" />}
                <span>
                  ≈ {estBars.toLocaleString()} แท่ง {p.tf}
                  {tooMany && ` · ต้องใช้แท่ง ${base.tf} ราว ${estBase.toLocaleString()} แท่ง เกิน ${FX_MAX_BASE.toLocaleString()} — เลือก timeframe ใหญ่ขึ้นหรือช่วงสั้นลง`}
                </span>
              </p>
            )}
            {endMs !== null && rangeOk && (
              <p className="text-[10px] leading-snug text-muted-foreground">ข้อมูลในเครื่องเก็บต่อเนื่องจนถึงแท่งล่าสุด ช่วงที่จบในอดีตจึงดึงตั้งแต่วันเริ่มมาจนถึงปัจจุบัน</p>
            )}
          </div>
        )}

        {/* What the choice costs, then the buttons */}
        <div className="space-y-2">
          {candidate && !tooMany && (
            <p className="flex items-start gap-1.5 rounded-md bg-muted/60 px-3 py-2 text-[11px] leading-snug">
              <HardDrives size={13} className="mt-px shrink-0 text-muted-foreground" />
              {credits === null ? <span className="text-muted-foreground">กำลังดูข้อมูลในเครื่อง…</span>
                : credits === 0 ? <span>ในเครื่องมีครบแล้ว — <b>ไม่ใช้โควตา</b></span>
                : (
                  <span>
                    {onDevice ? "ในเครื่องยังไม่ครบ" : "ในเครื่องยังไม่มีข้อมูลชุดนี้"} — ดึงเพิ่มประมาณ <b className="tabular-nums">{credits} ครั้ง</b>
                    {left !== null && <span className="text-muted-foreground"> จากที่เหลือวันนี้ {left.toLocaleString()}</span>}
                    {credits > 8 && <span className="text-muted-foreground"> · ใช้เวลาราว {Math.ceil(credits / 8)} นาที (จำกัด 8 ครั้งต่อนาที)</span>}
                  </span>
                )}
            </p>
          )}
          {credits !== null && credits > 0 && left !== null && credits > left && (
            <p className="flex items-start gap-1 text-[11px] text-down"><Warning size={13} className="mt-px shrink-0" /> โควตาที่เหลือวันนี้ไม่พอ — ดึงได้บางส่วน ที่เหลือดึงต่อหลังโควตาเริ่มนับใหม่</p>
          )}
          {credits === 0 ? (
            <Button size="lg" className="h-11 w-full text-sm" disabled={!candidate || tooMany || p.loading} onClick={() => apply(false)}>แสดง{what}</Button>
          ) : (
            <>
              <Button size="lg" className="h-11 w-full text-sm" disabled={!candidate || tooMany || p.loading || credits === null} onClick={() => apply(true)}>
                ดึงข้อมูลและแสดง{what}
              </Button>
              {onDevice && (
                <Button variant="outline" size="lg" className="h-10 w-full" disabled={!candidate || tooMany || p.loading} onClick={() => apply(false)}>
                  แสดงเท่าที่มีในเครื่อง (ไม่ใช้โควตา)
                </Button>
              )}
            </>
          )}
        </div>

        <QuotaCard usage={p.usage} busy={p.usageBusy} error={p.usageError} onSync={p.onSyncUsage} />

        <section className="space-y-2 rounded-lg border px-3 py-3">
          <h3 className="flex items-center gap-1.5 text-[11px] font-semibold"><HardDrives size={14} className="text-muted-foreground" /> ข้อมูลที่เก็บในเครื่องนี้</h3>
          <p className="text-[10px] leading-snug text-muted-foreground">
            แท่งเทียนที่ดึงแล้วเก็บในฐานข้อมูลของเบราว์เซอร์ การเปิดหน้า เปลี่ยนคู่เงิน timeframe หรือการตั้งค่า ใช้ข้อมูลชุดนี้และไม่ใช้โควตา ·
            หน้านี้ติดต่อ Twelve Data เฉพาะเมื่อกดปุ่มดึงข้อมูลหรืออัปเดต
          </p>
          <div className="space-y-1 border-t pt-2 text-[10px] tabular-nums text-muted-foreground">
            {here.length > 0 ? here.map((b) => (
              <p key={b.tf} className="flex flex-wrap items-baseline gap-x-1.5">
                <b className="font-semibold text-foreground">{p.pair.symbol} {b.tf}</b>
                <span>{b.rows.toLocaleString()} แท่ง</span>
                {b.first !== null && b.last !== null && <span>{fmtDate(b.first, true)} → {fmtDate(b.last, true)}</span>}
              </p>
            )) : <p>ยังไม่มีข้อมูลของ {p.pair.symbol}</p>}
            {store && store.length > 0 && (
              <p className="flex flex-wrap items-center gap-x-1.5 pt-1">
                <span>เก็บอยู่ {storedPairs} คู่เงิน ({[...new Set(store.map((b) => symbolOf(b.pair)))].join(", ")}) · ≈ {fmtBytes(storedRows * BYTES_PER_ROW)}</span>
                <button type="button"
                  onClick={() => {
                    if (!confirmClear) { setConfirmClear(true); return; }
                    void clearFxStore().then(() => { setStore([]); setConfirmClear(false); p.onCleared(); });
                  }}
                  onBlur={() => setConfirmClear(false)}
                  className={cn("ml-auto flex items-center gap-1 rounded px-1.5 py-1 font-medium", confirmClear ? "bg-down/10 text-down" : "text-foreground hover:bg-muted")}>
                  <Trash size={11} /> {confirmClear ? "กดอีกครั้งเพื่อลบทั้งหมด" : "ลบข้อมูลในเครื่อง"}
                </button>
              </p>
            )}
          </div>
        </section>
      </div>
    </Sheet>
  );
}
