"use client";

import { ArrowCounterClockwise, CaretRight, Funnel, LockSimple, TrendDown, TrendUp } from "@phosphor-icons/react";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { engineOf, getIndicator, sourceOf } from "@/lib/engine/registry";
import { CATEGORY_LABELS, HTF_LABELS, type BacktestConfig, type HtfInterval, type IndicatorDef, type Params, type StopKind, type StopRule, type TradeMode } from "@/lib/engine/types";
import { FX_HTF } from "@/lib/forex/bars";
import type { FxPair } from "@/lib/forex/pairs";
import { SourceBadge } from "@/app/klines/ui/indicator-picker";
import { MODE_OPTIONS } from "@/app/klines/ui/strategy-panel";
import { Labeled, NumInput, ParamField, Toggle } from "./fields";

/** Costs of one pair as the user set them (pips) */
export interface FxCosts {
  /** One round trip: spread + commission */
  spread: number;
  /** Swap per night for a Long / a Short, as the broker quotes it (negative = you pay) */
  swapLong: number;
  swapShort: number;
}

export interface FxFilterStatus {
  /** The chart timeframe is lower than the filter's */
  applies: boolean;
  loading: boolean;
  /** +1 Long only, −1 Short only, 0 unknown, null not computed yet */
  state: number | null;
}

const MODE_LABEL: Record<TradeMode, string> = { long: "ขาขึ้นอย่างเดียว (Long)", short: "ขาลงอย่างเดียว (Short)", both: "ทั้งสองทาง (Long + Short)" };

function Head({ n, children }: { n: number; children: React.ReactNode }) {
  return <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{n} · {children}</h3>;
}

function StopField({ label, rule, onChange, tone, pipsPerPct }: {
  label: string; rule: StopRule; onChange: (r: StopRule) => void; tone: string;
  /** Pips in 1% of the current price */
  pipsPerPct: number;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className={cn("text-[11px] font-medium", rule.kind !== "none" && tone)}>{label}</span>
        {rule.kind !== "none" && (
          <span className="flex items-center gap-1.5">
            {rule.kind === "pct" && pipsPerPct > 0 && <span className="text-[10px] text-muted-foreground">≈ {(rule.value * pipsPerPct).toFixed(0)} pip</span>}
            <NumInput value={rule.value} onChange={(value) => onChange({ ...rule, value })} min={0} max={100} step={rule.kind === "pct" ? 0.05 : 0.1} className="h-8 w-16 text-center" ariaLabel={`${label} value`} />
            <span className="w-9 text-[10px] text-muted-foreground">{rule.kind === "pct" ? "%" : "× ATR"}</span>
          </span>
        )}
      </div>
      <Segmented<StopKind> size="sm" value={rule.kind} onChange={(kind) => onChange({ ...rule, kind })}
        options={[{ value: "none", label: "ปิด" }, { value: "pct", label: "% ราคา" }, { value: "atr", label: "ATR(14)" }]} aria-label={label} />
    </div>
  );
}

export function FxSettings(p: {
  pair: FxPair;
  def: IndicatorDef;
  params: Params;
  onParam: (key: string, v: number) => void;
  onResetParams: () => void;
  onOpenPicker: () => void;
  config: BacktestConfig;
  onConfig: (c: BacktestConfig) => void;
  costs: FxCosts;
  onCosts: (c: FxCosts) => void;
  /** Engine fee per side the spread was converted to, and the price it was converted at */
  feePct: number;
  refPrice: number;
  warmup: number;
  filter: FxFilterStatus;
  onOpenFilterPicker: () => void;
}) {
  const { pair, def, params, config, costs } = p;
  const engine = engineOf(def, params);
  const exposure = engine.kind === "exposure";
  const paramsChanged = def.params.some((x) => !x.locked && params[x.key] !== x.default);
  const visible = def.params.filter((pd) => !pd.visibleWhen || (params[pd.visibleWhen.key] ?? 0) === pd.visibleWhen.value);
  const pipsPerPct = p.refPrice > 0 ? p.refPrice / 100 / pair.pip : 0;
  const htf = config.htf;
  const filterDef = getIndicator(htf.indicator);
  const stop = (key: "stopLoss" | "takeProfit" | "trailing") => (r: StopRule) => p.onConfig({ ...config, [key]: r });

  return (
    <div className="space-y-5 p-4">
      <section className="space-y-2.5">
        <Head n={1}>Indicator ที่ใช้สร้างสัญญาณ</Head>
        <button type="button" onClick={p.onOpenPicker} className="flex w-full items-center gap-3 rounded-md border px-3 py-2.5 text-left transition-colors hover:bg-muted/50">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <SourceBadge source={sourceOf(def)} />
              <span className="truncate text-sm font-semibold">{def.name}</span>
              <span className="shrink-0 text-[9px] text-muted-foreground">{CATEGORY_LABELS[def.category]}</span>
            </div>
            <p className="mt-0.5 text-[10px] text-muted-foreground">แตะเพื่อเปลี่ยน · อุ่นเครื่อง {p.warmup.toLocaleString()} แท่ง</p>
          </div>
          <CaretRight size={16} className="shrink-0 text-muted-foreground" />
        </button>
        <div className="grid gap-1 text-[11px] leading-snug">
          {def.longRule && <p className="flex gap-1.5"><TrendUp size={14} className="mt-px shrink-0 text-up" /><span><b className="text-up">ขาขึ้น:</b> {def.longRule}</span></p>}
          {def.shortRule && <p className="flex gap-1.5"><TrendDown size={14} className="mt-px shrink-0 text-down" /><span><b className="text-down">ขาลง:</b> {def.shortRule}</span></p>}
          {def.description && <p className="text-muted-foreground">{def.description}</p>}
        </div>
        {visible.length > 0 && (
          <div className="space-y-2.5 pt-1">
            {visible.map((pd) => <ParamField key={pd.key} pd={pd} value={params[pd.key]} onChange={(v) => p.onParam(pd.key, v)} />)}
            {paramsChanged && (
              <button type="button" onClick={p.onResetParams} className="flex items-center gap-1 text-[10px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                <ArrowCounterClockwise size={11} /> กลับค่าเริ่มต้นทั้งหมด
              </button>
            )}
          </div>
        )}
      </section>

      <section className="space-y-2">
        <Head n={2}>ทิศทางการเทรด</Head>
        {exposure ? (
          <p className="flex items-start gap-2 rounded-md border px-3 py-2.5 text-[11px]">
            <LockSimple size={14} className="mt-px shrink-0 text-muted-foreground" />
            <span><b>{MODE_LABEL[engine.direction]}</b><span className="block text-[10px] text-muted-foreground">กลยุทธ์นี้กำหนดทิศทางและจังหวะเข้า-ออกเอง</span></span>
          </p>
        ) : (
          <Segmented<TradeMode> size="lg" value={config.mode} onChange={(mode) => p.onConfig({ ...config, mode })} options={MODE_OPTIONS} aria-label="ทิศทางการเทรด" />
        )}
      </section>

      {!exposure && (
        <section className="space-y-3">
          <Head n={3}>จุดออกเพิ่มเติม</Head>
          <StopField label="Stop-loss" rule={config.stopLoss} onChange={stop("stopLoss")} tone="text-down" pipsPerPct={pipsPerPct} />
          <StopField label="Take-profit" rule={config.takeProfit} onChange={stop("takeProfit")} tone="text-up" pipsPerPct={pipsPerPct} />
          <StopField label="Trailing stop" rule={config.trailing} onChange={stop("trailing")} tone="text-warn" pipsPerPct={pipsPerPct} />
        </section>
      )}

      <section className="space-y-2.5">
        <Head n={exposure ? 3 : 4}>ต้นทุนของ {pair.symbol}</Head>
        <Labeled label="Spread + ค่าคอมมิชชัน ต่อหนึ่งรอบ (เข้า + ออก)" unit="pip"
          hint={<>หักจากทุกไม้ · คิดเป็น {p.feePct.toFixed(4)}% ต่อข้างที่ราคา {p.refPrice ? p.refPrice.toFixed(pair.digits) : "—"}{costs.spread !== pair.spread && <> · <button type="button" className="underline underline-offset-2" onClick={() => p.onCosts({ ...costs, spread: pair.spread })}>ค่าเริ่มต้น {pair.spread}</button></>}</>}>
          <NumInput value={costs.spread} onChange={(spread) => p.onCosts({ ...costs, spread })} min={0} max={200} step={0.1} className="w-24" ariaLabel="spread ต่อรอบ" />
        </Labeled>
        <div className="grid grid-cols-2 gap-2">
          <Labeled label="Swap ต่อคืน · Long" unit="pip">
            <NumInput value={costs.swapLong} onChange={(swapLong) => p.onCosts({ ...costs, swapLong })} min={-100} max={100} step={0.1} className="w-full min-w-0" ariaLabel="swap long" />
          </Labeled>
          <Labeled label="Swap ต่อคืน · Short" unit="pip">
            <NumInput value={costs.swapShort} onChange={(swapShort) => p.onCosts({ ...costs, swapShort })} min={-100} max={100} step={0.1} className="w-full min-w-0" ariaLabel="swap short" />
          </Labeled>
        </div>
        <p className="text-[10px] leading-snug text-muted-foreground">Swap ใส่ตามที่โบรกเกอร์แสดง (ติดลบ = จ่าย) · แสดงเป็นค่าประมาณแยกในผลทดสอบ ไม่รวมในเส้นกำไรสะสม</p>
      </section>

      <section className="space-y-2.5">
        <Head n={exposure ? 4 : 5}>ตัวกรองเทรนด์ใหญ่</Head>
        <Toggle on={htf.enabled} onChange={(enabled) => p.onConfig({ ...config, htf: { ...htf, enabled } })}
          label="เปิดไม้เฉพาะฝั่งเดียวกับเทรนด์ของ timeframe ใหญ่"
          hint="สัญญาณที่สวนทิศยังใช้ปิดไม้ได้ แต่ไม่เปิดไม้ใหม่ · ใช้เฉพาะแท่งที่ปิดแล้ว" />
        {htf.enabled && (
          <>
            <button type="button" onClick={p.onOpenFilterPicker} className="flex w-full items-center gap-2 rounded-md border px-3 py-2 text-left hover:bg-muted/50">
              <Funnel size={14} className="shrink-0 text-primary" />
              <span className="min-w-0 flex-1 truncate text-xs font-medium">{filterDef?.name ?? htf.indicator}</span>
              <CaretRight size={14} className="shrink-0 text-muted-foreground" />
            </button>
            <Segmented<HtfInterval> size="sm" value={htf.interval} onChange={(interval) => p.onConfig({ ...config, htf: { ...htf, interval } })}
              options={FX_HTF.map((i) => ({ value: i, label: HTF_LABELS[i] }))} aria-label="timeframe ของตัวกรอง" />
            {!p.filter.applies ? (
              <p className="text-[10px] text-warn">ใช้ได้เมื่อกราฟเป็น timeframe ต่ำกว่าตัวกรอง — ตอนนี้ไม่มีผล</p>
            ) : p.filter.loading || p.filter.state === null ? (
              <p className="animate-pulse text-[10px] text-muted-foreground">กำลังโหลดข้อมูล timeframe ใหญ่…</p>
            ) : (
              <p className="text-[11px]">
                {p.filter.state === 1 ? <b className="inline-flex items-center gap-1 text-up"><TrendUp size={13} weight="bold" /> ขาขึ้น · เปิดได้เฉพาะ Long</b>
                  : p.filter.state === -1 ? <b className="inline-flex items-center gap-1 text-down"><TrendDown size={13} weight="bold" /> ขาลง · เปิดได้เฉพาะ Short</b>
                  : <b className="text-muted-foreground">ยังไม่ทราบทิศ · ไม่เปิดไม้</b>}
              </p>
            )}
          </>
        )}
      </section>
    </div>
  );
}
