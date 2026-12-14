"use client";

import { useEffect, useState } from "react";
import { CircleNotch } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { AbortedError } from "@/lib/engine/worker/pool";
import type { JobOutput, RunJob } from "@/lib/engine/runner";
import type { BacktestConfig, BacktestSummary } from "@/lib/engine/types";
import type { PipStats } from "@/lib/forex/costs";
import { fxIndicators } from "@/lib/forex/indicators";
import { fmtFx, fmtPips, type FxPair } from "@/lib/forex/pairs";
import { calcLot, quoteSource } from "@/lib/forex/positionCalculator";
import type { FxDayUsage } from "@/lib/forex/usage";
import { fmtPct, toneClass } from "@/app/klines/lib/format";
import { Sparkline } from "@/app/klines/ui/equity-chart";
import { useLocalState } from "@/app/klines/lib/use-local-state";
import { loadFxRows } from "../lib/client";
import { Labeled, NumInput } from "./fields";

function Cell({ label, value, sub, className }: { label: string; value: string; sub?: string; className?: string }) {
  return (
    <div className="min-w-0 bg-card px-3 py-2.5">
      <dt className="text-[10px] text-muted-foreground">{label}</dt>
      <dd className={cn("truncate text-sm font-semibold tabular-nums", className)}>{value}</dd>
      {sub && <dd className="truncate text-[10px] text-muted-foreground">{sub}</dd>}
    </div>
  );
}

/** The backtest's trades in pips, with the swap estimate */
export function PipsCard({ stats: s, hasSwap }: { stats: PipStats; hasSwap: boolean }) {
  if (!s.trades) return null;
  const after = s.netPips + s.swapPips;
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-semibold">ผลเป็น pip <span className="font-normal text-muted-foreground">· ทุกไม้ขนาดเท่ากัน หลังหักต้นทุนต่อรอบ</span></h3>
      <dl className="grid grid-cols-2 gap-px overflow-clip rounded-lg border bg-border sm:grid-cols-4">
        <Cell label="รวมทุกไม้" value={`${fmtPips(s.netPips)} pip`} className={toneClass(s.netPips)} sub={`${s.trades} ไม้`} />
        <Cell label="เฉลี่ยต่อไม้" value={`${fmtPips(s.avgPips)} pip`} className={toneClass(s.avgPips)} />
        <Cell label="ดีสุด / แย่สุด" value={`${fmtPips(s.bestPips, 0)} / ${fmtPips(s.worstPips, 0)}`} />
        {hasSwap
          ? <Cell label="Swap (ประมาณ)" value={`${fmtPips(s.swapPips)} pip`} className={toneClass(s.swapPips)} sub={`${s.nights} คืน · หลัง swap ${fmtPips(after)} pip`} />
          : <Cell label="ถือข้ามคืน" value={`${s.nights} คืน`} sub="ใส่ swap ในตั้งค่าเพื่อประมาณ" />}
      </dl>
    </section>
  );
}

// ─── Ranking ─────────────────────────────────────────────────
interface RankRow {
  id: string;
  name: string;
  summary: BacktestSummary | null;
  error: string | null;
}

/** Every forex-usable indicator at its default settings on the loaded candles, best return first */
export function RankSheet({ open, onClose, dataId, config, runMany, selected, onPick, title }: {
  open: boolean;
  onClose: () => void;
  /** Identity of the loaded candles — a new one runs the ranking again */
  dataId: string | null;
  config: BacktestConfig;
  runMany: (jobs: RunJob[], onProgress: (done: number, total: number) => void, signal: AbortSignal) => Promise<(JobOutput | Error)[]>;
  selected: string;
  onPick: (id: string) => void;
  title: string;
}) {
  const cfgKey = JSON.stringify(config);
  /** What a ranking belongs to — one for other candles or settings is not shown */
  const runKey = `${dataId}|${cfgKey}`;
  const [done, setDone] = useState<{ key: string; rows: RankRow[] } | null>(null);
  const [step, setStep] = useState<{ key: string; done: number; total: number } | null>(null);
  const rows = done?.key === runKey ? done.rows : null;
  const progress = step?.key === runKey ? step : null;

  useEffect(() => {
    if (!open || !dataId) return;
    const ctrl = new AbortController();
    const defs = fxIndicators();
    const cfg = JSON.parse(cfgKey) as BacktestConfig;
    runMany(defs.map((d) => ({ indicatorId: d.id, config: cfg, full: false })), (n, total) => setStep({ key: runKey, done: n, total }), ctrl.signal)
      .then((out) => {
        if (ctrl.signal.aborted) return;
        const list = defs.map((d, i): RankRow => {
          const r = out[i];
          return r instanceof Error ? { id: d.id, name: d.name, summary: null, error: r.message } : { id: d.id, name: d.name, summary: r as BacktestSummary, error: null };
        });
        list.sort((a, b) => (b.summary?.totalReturnPct ?? -Infinity) - (a.summary?.totalReturnPct ?? -Infinity));
        setDone({ key: runKey, rows: list });
      })
      .catch((err) => { if (!(err instanceof AbortedError) && !ctrl.signal.aborted) setDone({ key: runKey, rows: [] }); });
    return () => ctrl.abort();
  }, [open, dataId, cfgKey, runKey, runMany]);

  return (
    <Sheet open={open} onClose={onClose} title="จัดอันดับ indicator" description={`${title} · ค่าเริ่มต้นของแต่ละตัว ต้นทุนและตัวกรองตามที่ตั้งไว้ · แตะเพื่อเปิดบนกราฟ`}>
      <div className="p-4">
        {!rows ? (
          <p className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
            <CircleNotch size={14} className="animate-spin" /> กำลังทดสอบ {progress ? `${progress.done} / ${progress.total}` : ""}
          </p>
        ) : (
          <ul className="divide-y rounded-md border">
            {rows.map((r, i) => (
              <li key={r.id}>
                <button type="button" disabled={!r.summary} onClick={() => { onPick(r.id); onClose(); }}
                  className={cn("flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/50 disabled:opacity-50", r.id === selected && "bg-primary/10")}>
                  <span className="w-5 shrink-0 text-right text-[10px] tabular-nums text-muted-foreground">{i + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium">{r.name}</span>
                    <span className="block truncate text-[10px] text-muted-foreground">
                      {r.summary ? <>{r.summary.totalTrades} ไม้ · ชนะ {r.summary.winRate.toFixed(0)}%<span className="max-sm:hidden"> · ขาดทุนสูงสุด {r.summary.maxDrawdownPct.toFixed(1)}%</span></> : r.error}
                    </span>
                  </span>
                  {r.summary && <Sparkline values={r.summary.spark} />}
                  {r.summary && <b className={cn("w-16 shrink-0 text-right text-xs tabular-nums", toneClass(r.summary.totalReturnPct))}>{fmtPct(r.summary.totalReturnPct)}</b>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sheet>
  );
}

// ─── Position size ───────────────────────────────────────────
interface LotPrefs {
  balance: number;
  riskPct: number;
  stopPips: number;
  leverage: number;
}

/** How many lots risk a chosen share of a USD account when the stop-loss is this many pips away */
export function LotCalc({ pair, price, apiKey, onUsage }: { pair: FxPair; price: number | null; apiKey: string; onUsage?: (u: FxDayUsage) => void }) {
  const [prefs, setPrefs] = useLocalState<LotPrefs>("fx.lot", { balance: 1000, riskPct: 1, stopPips: 20, leverage: 100 });
  /** USD value of other quote currencies, by the pair it was read from */
  const [rates, setRates] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const src = quoteSource(pair);
  const needs = src && typeof src === "object" ? src : null;
  const fetched = needs ? rates[needs.pair.id] : undefined;
  const quoteUsd = !price ? null
    : src === "usd" ? 1
    : src === "self" ? 1 / price
    : needs && fetched ? (needs.invert ? 1 / fetched : fetched)
    : null;
  const r = price && quoteUsd ? calcLot({ pair, price, quoteUsd, ...prefs }) : null;

  const loadRate = () => {
    if (!needs) return;
    setBusy(true);
    setError(null);
    // What the device keeps is used when it is current; otherwise one request
    loadFxRows(apiKey, needs.pair.id, { tf: "1h", count: 2, to: null }, "fill", new AbortController().signal)
      .then((l) => {
        if (l.usage) onUsage?.(l.usage);
        const last = l.rows[l.rows.length - 1];
        if (last) setRates((cur) => ({ ...cur, [needs.pair.id]: last[4] }));
        else setError("ไม่มีข้อมูลอัตราแลกเปลี่ยน");
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  const set = (k: keyof LotPrefs) => (v: number) => setPrefs((cur) => ({ ...cur, [k]: v }));
  const usd = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

  return (
    <div className="space-y-3 p-4">
      <div className="grid grid-cols-2 gap-2.5">
        <Labeled label="เงินในบัญชี" unit="USD"><NumInput value={prefs.balance} onChange={set("balance")} min={1} max={100_000_000} step={100} className="w-full min-w-0" ariaLabel="เงินในบัญชี" /></Labeled>
        <Labeled label="ยอมเสียต่อไม้" unit="%"><NumInput value={prefs.riskPct} onChange={set("riskPct")} min={0.01} max={100} step={0.25} className="w-full min-w-0" ariaLabel="ความเสี่ยงต่อไม้" /></Labeled>
        <Labeled label="ระยะ Stop-loss" unit="pip"><NumInput value={prefs.stopPips} onChange={set("stopPips")} min={0.1} max={100_000} step={1} className="w-full min-w-0" ariaLabel="ระยะ stop-loss" /></Labeled>
        <Labeled label="Leverage" unit="เท่า"><NumInput value={prefs.leverage} onChange={set("leverage")} min={1} max={3000} step={10} className="w-full min-w-0" ariaLabel="leverage" /></Labeled>
      </div>

      {needs && !fetched ? (
        <div className="space-y-1.5 rounded-md border border-dashed px-3 py-2.5 text-[11px] text-muted-foreground">
          <p>{pair.symbol} จ่ายกำไรเป็น {pair.quote} — ต้องใช้ราคา {needs.pair.symbol} เพื่อแปลงเป็น USD (ใช้โควตาข้อมูล 1 ครั้ง ถ้าในเครื่องยังไม่มีราคาล่าสุด)</p>
          <Button variant="outline" size="sm" onClick={loadRate} disabled={busy}>{busy && <CircleNotch size={12} className="animate-spin" />} ดึงราคา {needs.pair.symbol}</Button>
          {error && <p className="text-down">{error}</p>}
        </div>
      ) : !r ? (
        <p className="rounded-md border border-dashed px-3 py-2.5 text-[11px] text-muted-foreground">{price ? "ใส่ตัวเลขให้ครบ" : "รอราคาของคู่เงิน"}</p>
      ) : (
        <dl className="grid grid-cols-2 gap-px overflow-clip rounded-lg border bg-border">
          <Cell label="ขนาดไม้" value={`${r.lots.toFixed(2)} lot`} sub={`${r.units.toLocaleString("en-US")} ${pair.base}`} className={r.lots > 0 ? "" : "text-warn"} />
          <Cell label="เสียเมื่อชน Stop-loss" value={usd(r.riskUsd)} sub={`ตั้งไว้ ${usd((prefs.balance * prefs.riskPct) / 100)}`} />
          <Cell label="มูลค่าต่อ pip" value={usd(r.pipValue)} sub={`1 lot = ${usd(r.pipValueLot)}`} />
          <Cell label="Margin ที่ใช้" value={usd(r.margin)} sub={`${r.marginPct.toFixed(1)}% ของบัญชี`} className={r.marginPct > 100 ? "text-down" : ""} />
        </dl>
      )}
      {r && r.lots === 0 && <p className="text-[10px] text-warn">ความเสี่ยงที่ตั้งไว้น้อยกว่า 0.01 lot — เพิ่มเงินหรือความเสี่ยง หรือลดระยะ Stop-loss</p>}
      <p className="text-[10px] leading-snug text-muted-foreground">
        ที่ราคา {price ? fmtFx(price, pair) : "—"} · 1 lot = {pair.contract.toLocaleString("en-US")} {pair.base} · ปัดลงเป็นขั้น 0.01 lot · ยังไม่รวม spread และ swap
      </p>
    </div>
  );
}
