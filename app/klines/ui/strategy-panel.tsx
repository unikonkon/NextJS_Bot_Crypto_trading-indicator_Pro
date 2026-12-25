"use client";

import { useState } from "react";
import Link from "next/link";
import { BellRinging, BookmarkSimple, CaretRight, TrendUp, TrendDown, ArrowsDownUp, ArrowCounterClockwise, Minus, Plus, Warning, ChartLineUp, LockSimple, Info, Funnel, X, Robot } from "@phosphor-icons/react";
import { Segmented } from "@/components/ui/segmented";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { engineOf, sourceOf } from "@/lib/engine/registry";
import { SourceBadge } from "./indicator-picker";
import { allowed, type BtcStatus } from "./summary";
import { Switch } from "@/components/ui/switch";
import { BTC_CAUTION, CALM_NOTE, withExtras } from "@/lib/engine/labels";
import { DIRECTION_PARAM } from "@/lib/engine/indicators/position-machine";
import { hasDirection } from "../lib/styles";
import {
  CATEGORY_LABELS,
  SOURCE_LABELS,
  type BacktestConfig,
  type FillMode,
  type BacktestResult,
  type IndicatorDef,
  type ParamDef,
  type Params,
  type StopKind,
  type StopRule,
  type TradeMode,
  REAL_LONG_HOLD, REAL_SLIPPAGE,
} from "@/lib/engine/types";
import { fmtDate, fmtPct, toneClass } from "../lib/format";

interface Props {
  def: IndicatorDef;
  params: Params;
  onParam: (key: string, v: number) => void;
  onResetParams: () => void;
  onOpenPicker: () => void;
  config: BacktestConfig;
  onConfig: (c: BacktestConfig) => void;
  /** Trade direction — kept in the trade settings, or in the strategy's own parameter when it has one */
  onMode: (m: TradeMode) => void;
  /** Turn the big-trend filter on / off, keeping which one it is */
  onToggleHtf: (on: boolean) => void;
  btc: BtcStatus | null;
  /** Switch to the app's new starting setup (absent = it is already in use) */
  onUseDefaults?: () => void;
  result: BacktestResult | null;
  running: boolean;
  /** Error from the last run (validation / not enough data) */
  runError: string | null;
  /** Warm-up bars this strategy needs, and the evaluation window (undefined = whole dataset) */
  warmup: number;
  evalBars?: number;
  onShowResults: () => void;
  htf: HtfStatus;
  onClearHtf: () => void;
  /** Find the best filter for this strategy in the test lab */
  onFindHtf: () => void;
  /** Save this strategy + settings as a preset for the trading bot (/trading/Binance) */
  onSendToBot?: () => void;
  /** Id of the preset just sent (shows a link to the bot) */
  sentPresetId?: string | null;
  /** Save this strategy + settings + result to the local database (listed on /saved) */
  onSave?: () => void;
  /** "saved": this exact setup is in the list · "just": saved a moment ago */
  saved?: "saved" | "just" | null;
}

export const MODE_OPTIONS = [
  { value: "long" as TradeMode, label: <><TrendUp size={15} weight="bold" />ขาขึ้น</>, activeClass: "bg-up text-up-foreground" },
  { value: "short" as TradeMode, label: <><TrendDown size={15} weight="bold" />ขาลง</>, activeClass: "bg-down text-down-foreground" },
  { value: "both" as TradeMode, label: <><ArrowsDownUp size={15} weight="bold" />ทั้งสองทาง</>, activeClass: "bg-primary text-primary-foreground" },
];

const MODE_LABEL: Record<TradeMode, string> = { long: "ขาขึ้นอย่างเดียว (Long)", short: "ขาลงอย่างเดียว (Short)", both: "ทั้งสองทาง (Long + Short)" };
const FILL_LABEL: Record<FillMode, string> = { close: "ราคาปิดของแท่งสัญญาณ", nextOpen: "ราคาเปิดของแท่งถัดไป" };

const MODE_HELP: Record<TradeMode, string> = {
  long: "เปิด Long เมื่อมีสัญญาณขาขึ้น · ปิดเมื่อมีสัญญาณขาลง",
  short: "เปิด Short เมื่อมีสัญญาณขาลง · ปิดเมื่อมีสัญญาณขาขึ้น",
  both: "สลับฝั่งตามสัญญาณ: ขาขึ้น → Long, ขาลง → Short",
};

function decimals(step: number): number {
  const s = String(step);
  return s.includes(".") ? s.split(".")[1].length : 0;
}

/** Number input that lets the user clear/type freely; commits valid numbers, clamps on blur */
function NumInput({ value, onChange, min, max, step, className, ariaLabel }: {
  value: number; onChange: (v: number) => void; min: number; max: number; step: number; className?: string; ariaLabel?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  return (
    <input
      type="number"
      inputMode="decimal"
      aria-label={ariaLabel}
      value={draft ?? String(value)}
      step={step}
      min={min}
      max={max}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        setDraft(e.target.value);
        const v = parseFloat(e.target.value);
        if (Number.isFinite(v) && v >= min && v <= max) onChange(v);
      }}
      onBlur={() => {
        if (draft !== null) {
          const v = parseFloat(draft);
          onChange(clamp(Number.isFinite(v) ? v : value));
          setDraft(null);
        }
      }}
      className={cn("border bg-transparent text-center text-xs tabular-nums outline-none focus:border-ring [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none", className)}
    />
  );
}

function ParamField({ pd, value, onChange }: { pd: ParamDef; value: number; onChange: (v: number) => void }) {
  const dec = decimals(pd.step);
  const clamp = (v: number) => Math.min(pd.max, Math.max(pd.min, +v.toFixed(dec)));
  const changed = value !== pd.default;
  if (pd.toggle) {
    const on = value >= 0.5;
    return (
      <label className={cn("flex items-start gap-3 border px-3 py-2.5", on && "border-primary/50 bg-muted/40", pd.locked ? "opacity-80" : "cursor-pointer")}>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          disabled={pd.locked}
          onClick={() => onChange(on ? 0 : 1)}
          className={cn("relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors", on ? "bg-primary" : "bg-muted-foreground/30")}
        >
          <span className={cn("absolute top-0.5 size-4 rounded-full bg-background shadow transition-all", on ? "left-[18px]" : "left-0.5")} />
        </button>
        <span className="min-w-0">
          <span className="flex items-center gap-1 text-[11px] font-medium">{pd.label}{pd.locked && <LockSimple size={11} className="text-muted-foreground" />}</span>
          {pd.hint && <span className="mt-0.5 block text-[10px] leading-snug text-muted-foreground">{pd.hint}</span>}
        </span>
      </label>
    );
  }
  if (pd.options) {
    return (
      <label className="block space-y-1.5">
        <span className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-medium">
            {pd.label}
            {changed && <span className="ml-1.5 text-[9px] text-warn">ค่าเริ่มต้น {pd.options[pd.default]}</span>}
          </span>
        </span>
        <select
          value={Math.round(value)}
          onChange={(e) => onChange(Number(e.target.value))}
          className="h-9 w-full border bg-background px-2 text-xs outline-none focus:border-ring"
        >
          {pd.options.map((o, i) => <option key={o} value={i}>{o}</option>)}
        </select>
        {pd.hint && <span className="block text-[10px] text-muted-foreground">{pd.hint}</span>}
      </label>
    );
  }
  // Very wide ranges (e.g. bar counts up to millions) get a plain input — a slider would be useless
  const sliderOk = (pd.max - pd.min) / pd.step <= 5000;
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label className="min-w-0 text-[11px] font-medium">
          {pd.label}
          {changed && <span className="ml-1.5 text-[9px] text-warn">ค่าเริ่มต้น {pd.default}</span>}
        </label>
        {pd.hint && <span className="truncate text-[10px] text-muted-foreground">{pd.hint}</span>}
      </div>
      <div className="flex items-center gap-2">
        <div className="flex shrink-0">
          <button type="button" aria-label="ลด" onClick={() => onChange(clamp(value - pd.step))} className="grid size-10 place-items-center rounded-r-none border border-r-0 hover:bg-muted"><Minus size={13} /></button>
          <NumInput value={value} onChange={onChange} min={pd.min} max={pd.max} step={pd.step} className="h-10 w-16 rounded-none" ariaLabel={pd.label} />
          <button type="button" aria-label="เพิ่ม" onClick={() => onChange(clamp(value + pd.step))} className="grid size-10 place-items-center rounded-l-none border border-l-0 hover:bg-muted"><Plus size={13} /></button>
        </div>
        {sliderOk && (
          <input
            type="range"
            min={pd.min}
            max={pd.max}
            step={pd.step}
            value={value}
            onChange={(e) => onChange(clamp(parseFloat(e.target.value)))}
            className="h-10 min-w-0 flex-1 accent-primary"
            aria-label={pd.label}
          />
        )}
      </div>
    </div>
  );
}

export interface HtfStatus {
  /** A filter is applied (set from a row of the test lab) */
  enabled: boolean;
  /** e.g. "CCI Reversal 3D" */
  label: string;
  /** Filter on and the chart timeframe is lower than the filter's */
  applies: boolean;
  chartTf: string;
  loading: boolean;
  error: string | null;
  /** State at the last bar: +1 Long only, −1 Short only, 0 unknown, null not computed */
  state: number | null;
  since: number | null;
}

/** The applied higher-timeframe filter — found in the test lab, shown and removable here */
function HtfCard({ status, mode, onToggle, onClear, onFind }: { status: HtfStatus; mode: TradeMode; onToggle: (on: boolean) => void; onClear: () => void; onFind: () => void }) {
  if (!status.enabled) {
    return (
      <div className="flex items-center gap-3 border border-dashed px-3 py-2.5">
        <Funnel size={16} className="shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 text-[10px] leading-snug text-muted-foreground">
          ไม่ใช้ตัวกรอง · เปิดเพื่อใช้ {status.label} หรือให้ห้องทดสอบหาตัวที่เข้ากับกลยุทธ์นี้
        </p>
        <Button variant="outline" size="sm" onClick={onFind}>หาคู่ <CaretRight size={12} /></Button>
        <Switch checked={false} onChange={() => onToggle(true)} aria-label="ใช้ตัวกรองเทรนด์ใหญ่" />
      </div>
    );
  }
  return (
    <div className="space-y-2 border border-primary/50 bg-muted/30 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <Funnel size={14} className="shrink-0 text-primary" />
        <span className="min-w-0 flex-1 truncate text-[11px] font-semibold">กรองด้วย {status.label}</span>
        <button type="button" onClick={onFind} className="text-[10px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">เปลี่ยน</button>
        <button type="button" onClick={onClear} aria-label="เอาตัวกรองออก" className="grid size-7 place-items-center border text-muted-foreground hover:text-foreground"><X size={12} /></button>
      </div>
      {!status.applies ? (
        <p className="text-[10px] text-warn">ใช้ได้เมื่อกราฟเป็น timeframe ต่ำกว่าตัวกรอง (ตอนนี้ {status.chartTf}) — ตอนนี้ไม่มีผล</p>
      ) : status.error ? (
        <p className="text-[10px] text-down">{status.error}</p>
      ) : status.loading || status.state === null ? (
        <p className="animate-pulse text-[10px] text-muted-foreground">กำลังโหลดข้อมูล timeframe ใหญ่…</p>
      ) : (
        <p className="flex flex-wrap items-center gap-x-1.5 text-[11px]">
          {status.state === 1 ? (
            <b className="inline-flex items-center gap-1 text-up"><TrendUp size={13} weight="bold" /> ขาขึ้น · {allowed(1, mode)}</b>
          ) : status.state === -1 ? (
            <b className="inline-flex items-center gap-1 text-down"><TrendDown size={13} weight="bold" /> ขาลง · {allowed(-1, mode)}</b>
          ) : (
            <b className="text-muted-foreground">ยังไม่ทราบทิศ · ไม่เปิดไม้</b>
          )}
          {status.since !== null && status.state !== 0 && <span className="text-[10px] text-muted-foreground">ตั้งแต่ {fmtDate(status.since, true)}</span>}
        </p>
      )}
      <p className="text-[10px] leading-snug text-muted-foreground">
        สัญญาณที่สวนทิศยังใช้ปิดไม้ได้แต่ไม่เปิดไม้ใหม่ · ไม้ที่ถืออยู่ไม่ถูกบังคับปิดเมื่อทิศพลิก · แถบใต้กราฟ = ทิศที่อนุญาต
      </p>
    </div>
  );
}

function StopField({ label, rule, onChange, tone }: { label: string; rule: StopRule; onChange: (r: StopRule) => void; tone: string }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <span className={cn("text-[11px] font-medium", rule.kind !== "none" && tone)}>{label}</span>
        {rule.kind !== "none" && (
          <div className="flex items-center gap-1">
            <NumInput value={rule.value} onChange={(value) => onChange({ ...rule, value })} min={0} max={1000} step={rule.kind === "pct" ? 0.5 : 0.1} className="h-7 w-16" ariaLabel={`${label} value`} />
            <span className="w-8 text-[10px] text-muted-foreground">{rule.kind === "pct" ? "%" : "× ATR"}</span>
          </div>
        )}
      </div>
      <Segmented<StopKind>
        size="sm"
        value={rule.kind}
        onChange={(kind) => onChange({ ...rule, kind })}
        options={[
          { value: "none", label: "ปิด" },
          { value: "pct", label: "% ราคา" },
          { value: "atr", label: "ATR(14)" },
        ]}
      />
    </div>
  );
}

function BtcCard({ on, status, onToggle }: { on: boolean; status: BtcStatus | null; onToggle: (on: boolean) => void }) {
  return (
    <div className={cn("flex items-start gap-3 border px-3 py-2.5", on ? "border-primary/50 bg-muted/30" : "border-dashed")}>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold">ดู BTC ด้วย</p>
        <p className="mt-0.5 text-[10px] leading-snug text-muted-foreground">ซื้อเฉพาะตอน BTC ปิดวันเหนือค่าเฉลี่ย 200 วัน และชอร์ตเฉพาะตอนอยู่ใต้เส้น ใช้กับทุกเหรียญ ไม้ที่ถืออยู่ไม่ถูกบังคับปิด</p>
        <p className="mt-1 flex gap-1 text-[10px] leading-snug text-warn"><Warning size={12} className="mt-px shrink-0" /><span>{BTC_CAUTION}</span></p>
        {on && status?.error && <p className="mt-0.5 text-[10px] text-down">{status.error}</p>}
      </div>
      <Switch checked={on} onChange={onToggle} aria-label="ดู BTC ด้วย" />
    </div>
  );
}

export function StrategyPanel(props: Props) {
  const { onMode, onToggleHtf, btc, onUseDefaults } = props;
  const { def, params, onParam, onResetParams, onOpenPicker, config, onConfig, result, running, runError, warmup, evalBars, onShowResults, htf, onClearHtf, onFindHtf, onSendToBot, sentPresetId, onSave, saved } = props;
  const paramsChanged = def.params.some((p) => !p.locked && p.key !== DIRECTION_PARAM.key && params[p.key] !== p.default);
  const noExit = !config.exitOnOpposite && config.stopLoss.kind === "none" && config.takeProfit.kind === "none" && config.trailing.kind === "none";
  const engine = engineOf(def, params);
  const exposure = engine.kind === "exposure";
  const source = sourceOf(def);
  const defaultFill: FillMode = def.defaultFill ?? "close";
  const ownDirection = hasDirection(def);
  const visibleParams = def.params.filter((pd) => pd.key !== DIRECTION_PARAM.key && (!pd.visibleWhen || (params[pd.visibleWhen.key] ?? 0) === pd.visibleWhen.value));

  return (
    <div className="space-y-5 p-4">
      {/* 1. Indicator */}
      <section className="space-y-2">
        <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">1 · Indicator ที่ใช้สร้างสัญญาณ</h3>
        <button
          type="button"
          onClick={onOpenPicker}
          className="flex w-full items-center gap-3 border px-3 py-2.5 text-left transition-colors hover:bg-muted/50"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <SourceBadge source={source} />
              <span className="truncate text-sm font-semibold">{def.name}</span>
              <span className="shrink-0 border px-1.5 text-[9px] text-muted-foreground">{CATEGORY_LABELS[def.category]}</span>
            </div>
            <p className="mt-0.5 text-[10px] text-muted-foreground">{SOURCE_LABELS[source]} · แตะเพื่อเปลี่ยน indicator</p>
          </div>
          <CaretRight size={16} className="shrink-0 text-muted-foreground" />
        </button>
        <div className="grid gap-1 text-[11px] leading-snug">
          {def.longRule && <p className="flex gap-1.5"><TrendUp size={14} className="mt-px shrink-0 text-up" /><span><b className="text-up">ขาขึ้น:</b> {def.longRule}</span></p>}
          {def.shortRule && <p className="flex gap-1.5"><TrendDown size={14} className="mt-px shrink-0 text-down" /><span><b className="text-down">ขาลง:</b> {def.shortRule}</span></p>}
          {def.description && <p className="text-muted-foreground">{def.description}</p>}
        </div>
        <p className="flex gap-1.5 text-[10px] text-muted-foreground">
          <Info size={12} className="mt-px shrink-0" />
          อุ่นเครื่อง {warmup.toLocaleString()} แท่ง · {evalBars ? `ประเมิน ${evalBars.toLocaleString()} แท่งล่าสุด` : "ประเมินทุกแท่งหลังอุ่นเครื่อง"}
        </p>
      </section>

      {/* 2. Direction */}
      <section className="space-y-2">
        <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">2 · ทิศทางการเทรด</h3>
        {exposure && ownDirection ? (
          <>
            <Segmented<TradeMode> size="lg" value={engine.direction} onChange={onMode} options={MODE_OPTIONS} aria-label="ทิศทางการเทรด" />
            <p className="text-[10px] text-muted-foreground">
              กลยุทธ์นี้จัดการจังหวะเข้า-ออกเอง · เข้า-ออกที่{FILL_LABEL[engine.fill ?? "nextOpen"]} · ชอร์ตต้องใช้ตลาด Futures
            </p>
          </>
        ) : exposure ? (
          <div className="flex items-start gap-2 border px-3 py-2.5 text-[11px]">
            <LockSimple size={14} className="mt-px shrink-0 text-muted-foreground" />
            <span>
              <b>{MODE_LABEL[engine.direction]}</b>
              <span className="block text-[10px] text-muted-foreground">กลยุทธ์นี้กำหนดทิศทางและจังหวะเข้า-ออกเอง (ตามต้นฉบับ) · เข้า-ออกที่{FILL_LABEL[engine.fill ?? "nextOpen"]}</span>
            </span>
          </div>
        ) : (
          <>
            <Segmented<TradeMode> size="lg" value={config.mode} onChange={onMode} options={MODE_OPTIONS} aria-label="ทิศทางการเทรด" />
            <p className="text-[10px] text-muted-foreground">{MODE_HELP[config.mode]}</p>
            <div className="space-y-1 pt-1">
              <span className="text-[11px] font-medium">ราคาที่ใช้เข้า-ออก</span>
              <Segmented<BacktestConfig["fill"]>
                size="sm"
                value={config.fill}
                onChange={(fill) => onConfig({ ...config, fill })}
                options={[
                  { value: "auto", label: "อัตโนมัติ" },
                  { value: "close", label: "ปิดแท่ง" },
                  { value: "nextOpen", label: "เปิดแท่งถัดไป" },
                ]}
              />
              <p className="text-[10px] text-muted-foreground">
                {config.fill === "auto" ? `ค่าของ indicator นี้: ${FILL_LABEL[defaultFill]}` : FILL_LABEL[config.fill]}
              </p>
            </div>
          </>
        )}
      </section>

      {/* 2b. Higher-timeframe trend filter — applies to every strategy */}
      <section className="space-y-2">
        <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">ตัวกรองเทรนด์ใหญ่ (Multi-timeframe)</h3>
        <HtfCard status={htf} mode={exposure ? engine.direction : config.mode} onToggle={onToggleHtf} onClear={onClearHtf} onFind={onFindHtf} />
        <BtcCard on={!!config.btcFilter} status={btc} onToggle={(btcFilter) => onConfig(withExtras(config, { btcFilter }))} />
      </section>

      {/* 3. Params */}
      {def.params.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">3 · พารามิเตอร์</h3>
            {paramsChanged && (
              <button type="button" onClick={onResetParams} className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground">
                <ArrowCounterClockwise size={12} /> คืนค่าเริ่มต้น
              </button>
            )}
          </div>
          {visibleParams.map((pd) => (
            <ParamField key={pd.key} pd={pd} value={params[pd.key]} onChange={(v) => onParam(pd.key, v)} />
          ))}
        </section>
      )}

      {/* 4. Risk */}
      <section className="space-y-3">
        <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">4 · จุดตัดขาดทุน / ทำกำไร</h3>
        {exposure ? (
          <p className="flex gap-1.5 border px-3 py-2.5 text-[11px] text-muted-foreground">
            <LockSimple size={14} className="mt-px shrink-0" />
            กลยุทธ์นี้ใช้ stop / เป้าหมาย / เงื่อนไขออกของตัวเอง (ปรับได้ในพารามิเตอร์ด้านบน) — SL/TP ของหน้านี้จึงไม่ถูกใช้
          </p>
        ) : (
          <>
            <StopField label="Stop Loss" tone="text-down" rule={config.stopLoss} onChange={(stopLoss) => onConfig({ ...config, stopLoss })} />
            <StopField label="Take Profit" tone="text-up" rule={config.takeProfit} onChange={(takeProfit) => onConfig({ ...config, takeProfit })} />
            <StopField label="Trailing Stop" tone="text-warn" rule={config.trailing} onChange={(trailing) => onConfig({ ...config, trailing })} />
            <label className="flex cursor-pointer items-center gap-2 text-[11px]">
              <input type="checkbox" className="size-4 accent-primary" checked={config.exitOnOpposite} onChange={(e) => onConfig({ ...config, exitOnOpposite: e.target.checked })} />
              ปิดสถานะเมื่อเกิดสัญญาณฝั่งตรงข้าม
            </label>
            {noExit && (
              <p className="flex gap-1.5 text-[10px] text-warn"><Warning size={13} className="shrink-0" />ไม่มีเงื่อนไขปิดสถานะ — จะถือจนจบข้อมูล</p>
            )}
          </>
        )}
        <div className="space-y-1.5">
          <span className="text-[11px] font-medium">เงินต่อไม้</span>
          <Segmented<"full" | "calm">
            size="sm"
            value={config.sizing === "calm" ? "calm" : "full"}
            onChange={(sizing) => onConfig(withExtras(config, { sizing }))}
            options={[{ value: "full", label: "เต็มจำนวน" }, { value: "calm", label: "น้อยลงตอนแกว่งแรง" }]}
            aria-label="เงินต่อไม้"
          />
          <p className="text-[10px] text-muted-foreground">
            {config.sizing === "calm"
              ? `ยิ่งแท่งแกว่งกว้าง ยิ่งลงเงินน้อย เพื่อให้แต่ละไม้เหวี่ยงใกล้เคียงกัน ${CALM_NOTE}`
              : "ใช้เงินที่มีทั้งหมดทุกไม้ ได้เสียเต็มที่"}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1">
            <span className="text-[11px] font-medium">ค่าธรรมเนียม / ฝั่ง (%)</span>
            <NumInput value={config.feesPct} onChange={(v) => onConfig({ ...config, feesPct: v })} min={0} max={5} step={0.01} className="h-9 w-full px-2 text-left" />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] font-medium">Slippage / ฝั่ง (%)</span>
            <NumInput value={config.slippagePct} onChange={(v) => onConfig({ ...config, slippagePct: v })} min={0} max={5} step={0.01} className="h-9 w-full px-2 text-left" />
          </label>
          <label className="col-span-2 space-y-1">
            <span className="text-[11px] font-medium">ค่าถือ Long บน Futures / วัน (%)</span>
            <NumInput value={config.longHoldPct ?? 0} onChange={(v) => onConfig(withExtras(config, { longHoldPct: v }))} min={0} max={1} step={0.01} className="h-9 w-full px-2 text-left" />
          </label>
          <p className="col-span-2 text-[10px] leading-snug text-muted-foreground">
            Slippage = ราคาที่ได้จริงแย่กว่าราคาสัญญาณ เหรียญใหญ่ราว {REAL_SLIPPAGE}% · Spot ไม่มีค่าถือ ใส่ 0 · ค่าถือ Long บน Futures ของจริงเฉลี่ยราว {REAL_LONG_HOLD}% ต่อวัน ส่วน Short เฉลี่ยเกือบศูนย์จึงไม่คิด
          </p>
        </div>
      </section>

      {onUseDefaults && (
        <button type="button" onClick={onUseDefaults} className="flex min-h-11 w-full items-center gap-2 border px-3 py-2 text-left hover:bg-muted/50">
          <ArrowCounterClockwise size={14} className="shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-medium">ใช้ค่าเริ่มต้นใหม่ของแอป</span>
            <span className="block text-[10px] leading-snug text-muted-foreground">ทะลุกรอบบนแล้วตาม · แท่ง 4 ชม. · ซื้ออย่างเดียว · กรองเทรนด์ใหญ่ · หักราคาเลื่อน 0.05% · ย้อนหลัง 2 ปี (ย้อนกลับได้)</span>
          </span>
        </button>
      )}

      {/* Live result */}
      {/* stays at the bottom of the settings sheet (phones) while the values above are changed */}
      <section className="sticky bottom-0 -mx-4 border-t bg-background/95 px-4 py-3 backdrop-blur lg:static lg:mx-0 lg:rounded-xl lg:border lg:px-3">
        {runError ? (
          <p className="flex gap-1.5 text-[11px] text-warn"><Warning size={14} className="shrink-0" />{runError}</p>
        ) : (
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[10px] text-muted-foreground">{running ? "กำลังคำนวณ…" : "ผลตอบแทนรวม (ทบต้น)"}</p>
              <p className={cn("text-xl font-bold tabular-nums", result ? toneClass(result.totalReturnPct) : "text-muted-foreground", running && "opacity-50")}>
                {result ? fmtPct(result.totalReturnPct) : "—"}
              </p>
              {result && (
                <p className="text-[10px] tabular-nums text-muted-foreground">
                  {result.totalTrades} เทรด · ชนะ {result.winRate.toFixed(0)}% · DD −{result.maxDrawdownPct.toFixed(1)}%
                </p>
              )}
            </div>
            {onSave && (
              <Button variant="outline" size="lg" onClick={onSave} disabled={!result || running} className={cn(saved && "text-primary")}
                title={saved ? "บันทึกผลล่าสุดทับรายการเดิม" : "บันทึก indicator + ค่าที่ตั้ง + ผลทดสอบนี้ลงฐานข้อมูลในเครื่อง"}>
                <BookmarkSimple size={14} weight={saved ? "fill" : "regular"} /> {saved ? "บันทึกแล้ว" : "บันทึก"}
              </Button>
            )}
            <Button variant="outline" size="lg" onClick={onShowResults} disabled={!result}>
              <ChartLineUp size={14} /> ดูผล
            </Button>
          </div>
        )}
        {saved === "just" && (
          <p className="mt-2 flex items-center gap-2 border-t pt-2 text-[10px] text-up">
            <span className="min-w-0 flex-1">บันทึกลงฐานข้อมูลในเครื่องแล้ว</span>
            <Link href="/saved" className="inline-flex shrink-0 items-center gap-0.5 font-medium text-foreground underline-offset-2 hover:underline">
              ดูที่บันทึกไว้ <CaretRight size={11} />
            </Link>
          </p>
        )}
        {onSendToBot && (
          <div className="mt-2 flex items-center gap-2 border-t pt-2">
            {sentPresetId ? (
              <>
                <p className="min-w-0 flex-1 text-[10px] leading-snug text-up">ส่งกลยุทธ์นี้แล้ว — ใช้กับบอท หรือให้ server เฝ้าแล้วแจ้งเตือนได้</p>
                <Link href={`/alerts?preset=${encodeURIComponent(sentPresetId)}`}
                  className="inline-flex h-9 shrink-0 items-center gap-1 border px-3 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
                  <BellRinging size={13} /> แจ้งเตือน
                </Link>
                <Link href={`/trading/Binance?preset=${encodeURIComponent(sentPresetId)}`}
                  className="inline-flex h-9 shrink-0 items-center gap-1 bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90">
                  เปิดบอท <CaretRight size={12} />
                </Link>
              </>
            ) : (
              <>
                <p className="min-w-0 flex-1 text-[10px] leading-snug text-muted-foreground">
                  พอใจผลแล้ว? ส่ง indicator + ค่าทั้งหมดนี้ไปให้บอทเทรดจริงบน Binance
                </p>
                <Button variant="outline" size="lg" onClick={onSendToBot} disabled={running || !!runError} className="shrink-0">
                  <Robot size={14} /> ส่งไปบอทเทรด
                </Button>
              </>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
