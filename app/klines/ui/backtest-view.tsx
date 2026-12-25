"use client";

import { useEffect, useMemo, useState } from "react";
import { CircleNotch, Eye, EyeSlash, TrendDown, TrendUp, Warning } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { toBars } from "@/lib/engine/math";
import { yearsOf } from "@/lib/engine/backtest";
import { costText } from "@/lib/engine/labels";
import { htfTrend, normalizeHtf } from "@/lib/engine/htf";
import { getIndicator, htfIndicator, htfIndicatorWarmup } from "@/lib/engine/registry";
import { HTF_LABELS, type PanePlot, type SideStats, type Trade } from "@/lib/engine/types";
import { AbortedError } from "@/lib/engine/worker/pool";
import { loadBacktest, type BacktestSetup, type LoadedBacktest, type LoadStage } from "../lib/backtest-load";
import { EXIT_REASON_LABEL, fmtDate, fmtPct, toneClass } from "../lib/format";
import { useMediaQuery } from "../lib/use-media";
import { EquityChart } from "./equity-chart";
import PriceChart, { type ChartIndicator } from "./price-chart";
import { RuinNote, TradeList } from "./results-panel";
import { TradeNav } from "./trade-nav";
import { YearTable } from "./year-table";

type State =
  | { status: "loading"; stage: LoadStage | null }
  | { status: "done"; data: LoadedBacktest }
  | { status: "error"; message: string };

function Tile({ label, value, tone, sub }: { label: string; value: string; tone?: string; sub?: string }) {
  return (
    <div className="min-w-0 bg-card px-2.5 py-2">
      <p className="truncate text-[10px] text-muted-foreground">{label}</p>
      <p className={cn("truncate text-sm font-semibold tabular-nums", tone)}>{value}</p>
      {sub && <p className="truncate text-[10px] tabular-nums text-muted-foreground">{sub}</p>}
    </div>
  );
}

function SideTile({ long, s }: { long: boolean; s: SideStats }) {
  return (
    <div className="min-w-0 bg-card px-2.5 py-2">
      <p className={cn("flex items-center gap-1 truncate text-[10px]", long ? "text-up" : "text-down")}>
        {long ? <TrendUp size={11} weight="bold" /> : <TrendDown size={11} weight="bold" />} {long ? "ฝั่ง Long" : "ฝั่ง Short"}
      </p>
      <p className={cn("truncate text-sm font-semibold tabular-nums", s.trades ? toneClass(s.returnPct) : "text-muted-foreground")}>{s.trades ? fmtPct(s.returnPct, 1) : "—"}</p>
      <p className="truncate text-[10px] tabular-nums text-muted-foreground">{s.trades ? `${s.trades} เทรด · ชนะ ${s.winRate.toFixed(0)}%` : "ไม่มีเทรด"}</p>
    </div>
  );
}

/**
 * One backtest shown the way the chart page shows it, cut down to what is needed to judge a result:
 * the headline numbers, the price chart with every entry / exit, the equity curve and the trade list.
 * It loads the bars and runs the test itself. Give it a `key` (e.g. `setupId(setup)`) so a new setup starts clean.
 */
export function BacktestView({ setup, actions, load = loadBacktest, priceDigits, crypto = false }: {
  setup: BacktestSetup;
  /** Buttons for this result (save, open on the chart page…) — `loaded` is null until the test has run */
  actions?: (loaded: LoadedBacktest | null) => React.ReactNode;
  /** Where the bars come from and how the test is run — the crypto loader unless another market gives its own (a stable function) */
  load?: typeof loadBacktest;
  /** Decimals of the price scale and legend (left out = the chart's own formatting) */
  priceDigits?: number;
  /** Also show the result year by year and the costs taken off (the crypto pages) */
  crypto?: boolean;
}) {
  const [state, setState] = useState<State>({ status: "loading", stage: null });
  const [showTrades, setShowTrades] = useState(true);
  const [focus, setFocus] = useState<{ trade: Trade; seq: number } | null>(null);
  const isDesktop = useMediaQuery("(min-width: 1024px)", true);

  useEffect(() => {
    const ctrl = new AbortController();
    load(setup, ctrl.signal, (stage) => { if (!ctrl.signal.aborted) setState({ status: "loading", stage }); })
      .then((data) => { if (!ctrl.signal.aborted) setState({ status: "done", data }); })
      .catch((err) => {
        if (ctrl.signal.aborted || err instanceof AbortedError) return;
        setState({ status: "error", message: err instanceof Error ? err.message : String(err) });
      });
    return () => ctrl.abort();
  }, [setup, load]);

  const data = state.status === "done" ? state.data : null;
  const def = getIndicator(setup.indicatorId);
  const indicators = useMemo<ChartIndicator[]>(() => (def ? [{ def, params: setup.params, isStrategy: true }] : []), [def, setup.params]);

  // The trend filter's own lines on the price + a strip showing the allowed side (as on the chart page)
  const htfCfg = useMemo(() => normalizeHtf(setup.config.htf), [setup.config.htf]);
  const trend = useMemo(() => {
    if (!data?.htfKlines || !data.result.htf) return null;
    const h = htfIndicator(htfCfg);
    const tfMinutes = data.bars.length > 1 ? (data.bars.time[1] - data.bars.time[0]) / 60_000 : 0;
    return {
      label: `${h.def.name} ${HTF_LABELS[htfCfg.interval]}`,
      ...htfTrend(data.bars, toBars(data.htfKlines), h.def, h.params, htfCfg.interval, tfMinutes, {
        overlays: true, warmup: htfIndicatorWarmup(h.def, h.params, htfCfg.interval),
      }),
    };
  }, [data, htfCfg]);
  const htfPanes = useMemo<PanePlot[]>(() => (trend
    ? [{
        title: `ทิศ ${trend.label}`,
        series: [{
          kind: "histogram", title: `ทิศ ${trend.label}`, color: "#94a3b8",
          values: Array.from(trend.regime, (r) => (r === 0 ? null : r)),
          colors: Array.from(trend.regime, (r) => (r === 1 ? "rgba(16,185,129,0.32)" : r === -1 ? "rgba(239,68,68,0.32)" : null)),
        }],
      }]
    : []), [trend]);

  const start = data?.result.startIndex ?? 0;
  const curve = useMemo(() => data?.result.equityCurve.slice(start) ?? [], [data, start]);
  const benchmark = useMemo(() => {
    if (!data) return [];
    const c0 = data.bars.close[start];
    return data.bars.close.slice(start).map((c) => ((c - c0) / c0) * 100);
  }, [data, start]);

  const years = useMemo(() => (crypto && data && data.bars.length > 1 ? yearsOf(data.bars, data.result, data.bars.time[1] - data.bars.time[0]) : []), [crypto, data]);

  const focusNow = focus && data?.result.trades.includes(focus.trade) ? focus : null;
  const pick = (trade: Trade) => {
    setFocus((f) => ({ trade, seq: (f?.seq ?? 0) + 1 }));
    setShowTrades(true);
  };

  if (!data) {
    const st = state.status === "loading" ? state.stage : null;
    return (
      <div className="space-y-3 p-4">
        {actions && <div className="flex flex-wrap gap-1.5">{actions(null)}</div>}
        {state.status === "error" ? (
          <p className="flex items-start gap-2 border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            <Warning size={14} className="mt-0.5 shrink-0" /> <span>แสดงผลนี้ไม่ได้: {state.message}</span>
          </p>
        ) : (
          <p className="flex items-center justify-center gap-2 border bg-card px-3 py-16 text-xs text-muted-foreground">
            <CircleNotch size={14} className="animate-spin" />
            {st?.stage === "run" ? "กำลังทดสอบย้อนหลัง…"
              : st?.stage === "filter" ? "กำลังโหลดข้อมูลของตัวกรองเทรนด์ใหญ่…"
                : `กำลังโหลดแท่งเทียน…${st && st.loaded > 0 ? ` ${st.loaded.toLocaleString()} แท่ง` : ""}`}
          </p>
        )}
      </div>
    );
  }

  const r = data.result;
  const bars = data.bars;
  const beat = r.totalReturnPct - r.buyAndHoldPct;
  const evalCount = bars.length - r.startIndex;
  const exits = r.trades.reduce<Record<string, number>>((m, t) => { m[t.exitReason] = (m[t.exitReason] ?? 0) + 1; return m; }, {});

  return (
    <div className="space-y-3 p-3 sm:p-4">
      <RuinNote result={r} />
      {/* Headline */}
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className={cn("text-3xl font-bold leading-none tabular-nums", toneClass(r.totalReturnPct))}>{fmtPct(r.totalReturnPct)}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            ซื้อแล้วถือ <span className={toneClass(r.buyAndHoldPct)}>{fmtPct(r.buyAndHoldPct)}</span>
            {" · "}<span className={toneClass(beat)}>{beat >= 0 ? "ชนะ" : "แพ้"} {fmtPct(Math.abs(beat), 2, false)}</span>
          </p>
        </div>
        {r.openSide ? (
          <span className={cn("inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold", r.openSide === "long" ? "bg-up text-up-foreground" : "bg-down text-down-foreground")}>
            {r.openSide === "long" ? <TrendUp size={13} weight="bold" /> : <TrendDown size={13} weight="bold" />} ถือ {r.openSide === "long" ? "Long" : "Short"} อยู่
          </span>
        ) : (
          <span className="border px-2 py-1 text-[11px] text-muted-foreground">ไม่มีสถานะ</span>
        )}
        {actions && <div className="ml-auto flex flex-wrap gap-1.5">{actions(data)}</div>}
      </div>

      <div className="grid grid-cols-2 gap-px border bg-border sm:grid-cols-3 lg:grid-cols-6">
        <Tile label="จำนวนเทรด" value={r.totalTrades.toLocaleString()} sub={`${r.wins}W / ${r.losses}L`} />
        <Tile label="อัตราชนะ" value={`${r.winRate.toFixed(1)}%`} tone={r.winRate >= 50 ? "text-up" : "text-down"} sub={`ถือเฉลี่ย ${r.avgBarsHeld.toFixed(0)} แท่ง`} />
        <Tile label="Profit Factor" value={r.profitFactor === Infinity ? "∞" : r.profitFactor.toFixed(2)} tone={r.profitFactor > 1 ? "text-up" : "text-down"}
          sub={`เฉลี่ย ${fmtPct(r.avgWinPct, 1)} / ${fmtPct(r.avgLossPct, 1)}`} />
        <Tile label="Max Drawdown" value={`−${r.maxDrawdownPct.toFixed(1)}%`} tone="text-down" sub={`อยู่ในตลาด ${r.exposurePct.toFixed(0)}%`} />
        <SideTile long s={r.long} />
        <SideTile long={false} s={r.short} />
      </div>

      <p className="text-[10px] leading-relaxed text-muted-foreground">
        ประเมิน {evalCount.toLocaleString()} แท่ง · {fmtDate(bars.time[r.startIndex], true)} → {fmtDate(bars.time[bars.length - 1], true)}
        {r.startIndex > 0 && ` (อุ่นเครื่องก่อนหน้า ${r.startIndex.toLocaleString()} แท่ง)`}
        {" · "}เข้า-ออกที่{r.fill === "nextOpen" ? "ราคาเปิดแท่งถัดไป" : "ราคาปิดแท่งสัญญาณ"}
        {r.engine === "exposure" && " · กลยุทธ์จัดการการออกเอง"}
        {r.htf && (
          <> · ตัวกรอง {getIndicator(r.htf.indicator)?.name ?? r.htf.indicator} {HTF_LABELS[r.htf.interval]} กันไว้ <b className="text-foreground">{r.htf.blocked.toLocaleString()}</b> สัญญาณที่สวนเทรนด์ใหญ่</>
        )}
        {r.btc && <> · ดู BTC ด้วย กันไว้ <b className="text-foreground">{r.btc.blocked.toLocaleString()}</b> สัญญาณ</>}
        {setup.config.sizing === "calm" && " · ลงเงินน้อยลงตอนแกว่งแรง"}
        {crypto && ` · หักแล้ว: ${costText(setup.config)}`}
      </p>

      {/* Price chart with every entry / exit */}
      <div className="border bg-card">
        <div className="flex items-center gap-1.5 border-b px-2 py-1.5">
          <span className="min-w-0 flex-1 truncate text-[11px] font-medium">{def?.name ?? setup.indicatorId}</span>
          <TradeNav trades={r.trades} current={focusNow?.trade ?? null} onFocus={pick} />
          <button type="button" onClick={() => setShowTrades((v) => !v)} aria-label="แสดง/ซ่อนจุดเข้า-ออกของเทรด" title="แสดง/ซ่อนจุดเข้า-ออกของเทรด"
            className={cn("flex h-8 shrink-0 items-center gap-1 px-2 text-[11px]", showTrades ? "text-foreground" : "text-muted-foreground")}>
            {showTrades ? <Eye size={13} /> : <EyeSlash size={13} />}<span className="hidden sm:inline">เทรด</span>
          </button>
        </div>
        <PriceChart bars={bars} indicators={indicators} trades={r.trades} showTrades={showTrades} compact={!isDesktop} evalBars={data.evalBars}
          extraOverlays={trend?.overlays} extraPanes={htfPanes} focus={focusNow} priceDigits={priceDigits} />
      </div>

      {/* Equity */}
      <div className="border bg-card p-3">
        <EquityChart curve={curve} benchmark={benchmark} height={130} />
        <p className="mt-1 flex flex-wrap gap-x-3 text-[10px] text-muted-foreground">
          <span><span className="mr-1 inline-block h-0.5 w-3 bg-up align-middle" />กลยุทธ์ (ทบต้น รวมกำไรที่ยังไม่ปิด)</span>
          <span><span className="mr-1 inline-block w-3 border-t border-dashed border-current align-middle" />ซื้อแล้วถือ</span>
        </p>
      </div>

      {years.length > 1 && <YearTable rows={years} className="border bg-card p-3" />}

      {/* Trades */}
      <div className="space-y-2">
        <h3 className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs font-semibold">
          ประวัติการเทรด
          {Object.entries(exits).map(([k, v]) => (
            <span key={k} className="border px-1.5 py-0.5 text-[10px] font-normal tabular-nums text-muted-foreground">{EXIT_REASON_LABEL[k]} {v}</span>
          ))}
          <span className="ml-auto text-[10px] font-normal text-muted-foreground">แตะรายการเพื่อดูบนกราฟ</span>
        </h3>
        <TradeList trades={r.trades} onPick={pick} picked={focusNow?.trade ?? null} />
      </div>
    </div>
  );
}
