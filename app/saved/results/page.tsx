"use client";

/**
 * /saved/results — every saved test result in one comparison table (saved from the chart page or the test lab):
 * filter by indicator / coin / timeframe, sort, see the best of each indicator, and open a row for its settings,
 * its chart and what can be done with it.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, CaretDown, ChartLine, ChartLineUp, Flask, Funnel, House, PencilSimple, Star, Table, Trash, Warning, X } from "@phosphor-icons/react";
import { PageHeader, headerAction } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { INTERVAL_MINUTES, type Interval } from "@/lib/types/kline";
import { engineOf, getIndicator, normalizeParams, sourceOf } from "@/lib/engine/registry";
import {
  getDefaultId, listSaved, onSavedChange, removeSaved, requestOpen, setDefaultId, updateSaved, type SavedStrategy,
} from "@/lib/saved/strategies";
import { setupId } from "@/app/klines/lib/backtest-load";
import { fmtDate, fmtNum, fmtPct, fmtPrice, toneClass } from "@/app/klines/lib/format";
import { LAB_TFS, sendToLab } from "@/app/klines/lab/lib/plan";
import { BacktestView } from "@/app/klines/ui/backtest-view";
import { Sparkline } from "@/app/klines/ui/equity-chart";
import { SourceBadge } from "@/app/klines/ui/indicator-picker";
import { fxLoadBacktest } from "@/app/forex/lib/backtest-load";
import { openOnForex } from "@/app/forex/lib/open";
import { sendToFxLab } from "@/app/forex/lab/lib/plan";
import { fxPair } from "@/lib/forex/pairs";
import { byIndicator, coinOf, dataLabel, DIRECTION, filterOf, indicatorName, isForex, paramRows, savedView, stopLabel, tunedText } from "../ui/common";

type Sort = "return" | "beat" | "dd" | "win" | "pf" | "new";

const SORTS: { value: Sort; label: string }[] = [
  { value: "return", label: "กำไรสูงสุด" },
  { value: "beat", label: "ชนะซื้อถือมากสุด" },
  { value: "dd", label: "Drawdown ต่ำ" },
  { value: "win", label: "อัตราชนะ" },
  { value: "pf", label: "Profit Factor" },
  { value: "new", label: "บันทึกล่าสุด" },
];

function sortValue(s: SavedStrategy, by: Sort): number {
  const r = s.result;
  switch (by) {
    case "return": return r.totalReturnPct;
    case "beat": return r.totalReturnPct - r.buyAndHoldPct;
    case "dd": return -r.maxDrawdownPct;
    case "win": return r.winRate;
    case "pf": return r.profitFactor === Infinity ? 1e9 : r.profitFactor;
    case "new": return s.savedAt;
  }
}

const minutes = (tf: string) => INTERVAL_MINUTES[tf as Interval] ?? Number.MAX_SAFE_INTEGER;
const selectClass = "h-9 min-w-0 border bg-background px-2 text-[11px] outline-none focus:border-ring";

function Row({ label, value, changed }: { label: string; value: string; changed?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <dt className="min-w-0 text-muted-foreground">{label}</dt>
      <dd className={cn("shrink-0 text-right tabular-nums", changed && "font-semibold text-foreground")}>{value}</dd>
    </div>
  );
}

/** Everything about one saved result that the table row leaves out, and what can be done with it */
function Detail({ item, isDefault, onView, onOpen, onLab, onDefault, onRemove, onRename }: {
  item: SavedStrategy;
  isDefault: boolean;
  onView: () => void;
  onOpen: () => void;
  onLab: () => void;
  onDefault: () => void;
  onRemove: () => void;
  onRename: (name: string) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const forex = isForex(item);
  const def = getIndicator(item.indicatorId);
  const r = item.result;
  const cfg = item.config;
  const exposure = def ? engineOf(def, normalizeParams(def, item.params)).kind === "exposure" : r.engine === "exposure";
  const commitName = () => {
    const name = (draft ?? "").trim();
    if (name && name !== item.name) onRename(name);
    setDraft(null);
  };

  return (
    <div className="space-y-3 border-t bg-muted/20 px-3 py-3 text-[11px]">
      {!def && (
        <p className="flex gap-1.5 border border-warn/30 bg-warn/5 px-2 py-1.5 text-[10px] text-warn">
          <Warning size={13} className="shrink-0" /> indicator นี้ไม่มีในระบบแล้ว — ดูผลที่บันทึกได้ แต่เปิดกราฟไม่ได้
        </p>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="lg" onClick={onView} disabled={!def} title="รันใหม่จากค่าที่บันทึกไว้บนข้อมูลช่วงเดิม แล้วแสดงกราฟ จุดเข้า-ออก และประวัติการเทรด">
          <ChartLine size={14} /> ดูกราฟ + สรุป
        </Button>
        <Button variant="outline" size="lg" onClick={onOpen} disabled={!def}
          title={forex ? "เปิดบนหน้ากราฟ Forex พร้อมค่าที่บันทึกไว้ — ปรับค่า หรือให้ server เฝ้าและแจ้งเตือนได้ที่นั่น" : "เปิดบนหน้ากราฟพร้อมค่าที่บันทึกไว้ — ปรับค่าแล้วบันทึกทับรายการนี้ได้"}>
          <ChartLineUp size={14} /> {forex ? "เปิดที่กราฟ Forex · แก้ไขค่า" : "เปิดที่หน้ากราฟ · แก้ไขค่า"}
        </Button>
        <Button variant="outline" size="lg" onClick={onLab} disabled={!def}
          title={forex ? "นำกลยุทธ์นี้พร้อมค่าที่บันทึกไว้ ไปทดสอบกับหลายคู่เงิน / หลาย timeframe ในห้องทดสอบ Forex" : "นำกลยุทธ์นี้พร้อมค่าที่บันทึกไว้ ไปทดสอบกับหลายเหรียญ / หลาย timeframe"}>
          <Flask size={14} /> {forex ? "ทดสอบหลายคู่เงิน" : "ทดสอบหลายเหรียญ"}
        </Button>
        {/* The startup strategy is the crypto chart page's — a forex result cannot be it */}
        {!forex && (
          <Button variant="outline" size="lg" onClick={onDefault} disabled={!def && !isDefault} aria-pressed={isDefault}
            className={cn(isDefault && "border-primary text-primary dark:border-primary")}
            title={isDefault ? "ยกเลิกการแสดงเป็นอันแรกเมื่อเปิดหน้ากราฟ" : "แสดงกลยุทธ์นี้เป็นอันแรกเมื่อเปิดหน้ากราฟ"}>
            <House size={14} weight={isDefault ? "fill" : "regular"} /> {isDefault ? "เป็นหน้าแรกอยู่" : "ตั้งเป็นหน้าแรก"}
          </Button>
        )}
        <span className="ml-auto flex items-center gap-1.5">
          {confirm ? (
            <>
              <span>ลบผลนี้?</span>
              <Button variant="destructive" size="lg" onClick={onRemove}><Trash size={14} /> ลบ</Button>
              <Button variant="outline" size="lg" onClick={() => setConfirm(false)}>ยกเลิก</Button>
            </>
          ) : (
            <Button variant="outline" size="icon-lg" onClick={() => setConfirm(true)} aria-label={`ลบ ${item.name}`} title="ลบ"><Trash size={14} /></Button>
          )}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-muted-foreground">
        <span>ชื่อรายการ:</span>
        {draft !== null ? (
          <input autoFocus value={draft} maxLength={60} onChange={(e) => setDraft(e.target.value)} onBlur={commitName}
            onKeyDown={(e) => { if (e.key === "Enter") commitName(); if (e.key === "Escape") setDraft(null); }}
            aria-label="ชื่อรายการ" className="h-7 w-56 max-w-full border bg-background px-1.5 text-[11px] font-medium text-foreground outline-none focus:border-ring" />
        ) : (
          <button type="button" onClick={() => setDraft(item.name)} title="เปลี่ยนชื่อ" className="inline-flex items-center gap-1 font-medium text-foreground hover:underline">
            {item.name} <PencilSimple size={11} className="text-muted-foreground" />
          </button>
        )}
        <span className="tabular-nums">· บันทึกเมื่อ {fmtDate(item.savedAt, true)} จาก{item.source === "lab" ? "ห้องทดสอบ" : "หน้ากราฟ"}{forex && " Forex"}</span>
        <span className="tabular-nums">· ทดสอบ {fmtDate(r.from, true)} → {fmtDate(r.to, true)} · {r.bars.toLocaleString()} แท่ง · ราคา {fmtPrice(r.firstPrice)} → {fmtPrice(r.lastPrice)}</span>
      </div>

      <div className="grid gap-x-6 gap-y-3 md:grid-cols-3">
        <dl>
          <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">พารามิเตอร์</p>
          {def && paramRows(def, item.params).map((p) => <Row key={p.key} label={p.label} value={p.value} changed={p.changed} />)}
          {def && def.params.length === 0 && <p className="text-[10px] text-muted-foreground">ไม่มีพารามิเตอร์</p>}
          {!def && Object.entries(item.params).map(([k, v]) => <Row key={k} label={k} value={String(v)} />)}
          {item.overlays.length > 0 && <Row label="Indicator เพิ่มบนกราฟ" value={item.overlays.map((o) => getIndicator(o.id)?.name ?? o.id).join(", ")} />}
        </dl>
        <dl>
          <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">การเทรด</p>
          <Row label="ทิศทาง" value={DIRECTION[r.direction]} />
          {exposure ? (
            <p className="py-0.5 text-[10px] text-muted-foreground">กลยุทธ์นี้กำหนดจุดเข้า-ออกและ stop เอง</p>
          ) : (
            <>
              <Row label="Stop Loss" value={stopLabel(cfg.stopLoss)} changed={cfg.stopLoss.kind !== "none"} />
              <Row label="Take Profit" value={stopLabel(cfg.takeProfit)} changed={cfg.takeProfit.kind !== "none"} />
              <Row label="Trailing Stop" value={stopLabel(cfg.trailing)} changed={cfg.trailing.kind !== "none"} />
              <Row label="ปิดเมื่อสัญญาณกลับทาง" value={cfg.exitOnOpposite ? "ใช่" : "ไม่"} />
            </>
          )}
          <Row label="ราคาเข้า-ออก" value={r.fill === "close" ? "ปิดแท่งสัญญาณ" : "เปิดแท่งถัดไป"} />
          {cfg.sizing === "calm" && <Row label="เงินต่อไม้" value="น้อยลงตอนแกว่งแรง" changed />}
          {cfg.btcFilter && <Row label="ดู BTC ด้วย" value={r.btc ? `กันไว้ ${r.btc.blocked.toLocaleString()} สัญญาณ` : "ใช้"} changed />}
          <Row label={forex ? "ต้นทุน (spread คิดเป็น % ต่อข้าง)" : "ค่าธรรมเนียม / Slippage"} value={forex ? `${+cfg.feesPct.toFixed(5)}%` : `${cfg.feesPct}% / ${cfg.slippagePct}%`} />
          {!!cfg.longHoldPct && <Row label="ค่าถือ Long ต่อวัน (Futures)" value={`${cfg.longHoldPct}%`} changed />}
        </dl>
        <dl>
          <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">สถิติเพิ่มเติม</p>
          <Row label="Long" value={`${fmtPct(r.long.returnPct, 1)} · ${r.long.trades} เทรด · ชนะ ${r.long.winRate.toFixed(0)}%`} />
          <Row label="Short" value={`${fmtPct(r.short.returnPct, 1)} · ${r.short.trades} เทรด · ชนะ ${r.short.winRate.toFixed(0)}%`} />
          <Row label="กำไรเฉลี่ย / ขาดทุนเฉลี่ย" value={`${fmtPct(r.avgWinPct, 2)} / ${fmtPct(r.avgLossPct, 2)}`} />
          <Row label="ดีสุด / แย่สุด" value={`${fmtPct(r.bestTradePct, 1)} / ${fmtPct(r.worstTradePct, 1)}`} />
          <Row label="Sharpe (ต่อเทรด)" value={fmtNum(r.sharpeRatio)} />
          <Row label="ถือสถานะ" value={`${r.exposurePct.toFixed(0)}% ของเวลา · เฉลี่ย ${r.avgBarsHeld.toFixed(0)} แท่ง/เทรด`} />
          {r.htf && <Row label="ไม้ที่ตัวกรองกันไว้" value={r.htf.blocked.toLocaleString()} />}
        </dl>
      </div>
    </div>
  );
}

export default function SavedResultsPage() {
  const router = useRouter();
  const [db, setDb] = useState<{ items: SavedStrategy[]; defaultId: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ind, setInd] = useState("");
  const [coin, setCoin] = useState("");
  const [tf, setTf] = useState("");
  const [sort, setSort] = useState<Sort>("return");
  const [bestOnly, setBestOnly] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [viewId, setViewId] = useState<string | null>(null);

  const reload = useCallback(() => listSaved()
    .then((items) => setDb({ items, defaultId: getDefaultId() }))
    .catch((err) => {
      setDb((prev) => prev ?? { items: [], defaultId: null });
      setError(err instanceof Error ? err.message : String(err));
    }), []);

  useEffect(() => {
    const load = () => { void reload(); };
    // /saved/results?ind=… — "every result of this indicator", from the list on /saved
    void reload().then(() => { const q = new URLSearchParams(window.location.search).get("ind"); if (q) setInd(q); });
    window.addEventListener("focus", load);
    const off = onSavedChange(load);
    return () => { window.removeEventListener("focus", load); off(); };
  }, [reload]);

  const list = db?.items ?? null;
  const defaultId = db?.defaultId ?? null;
  const groups = useMemo(() => byIndicator(list ?? []), [list]);
  /** Ids of the best result of each indicator */
  const bestIds = useMemo(() => new Set(groups.map((g) => g.best.id)), [groups]);
  const coins = useMemo(() => [...new Set((list ?? []).map((s) => s.symbol))].sort(), [list]);
  const hasForex = useMemo(() => (list ?? []).some(isForex), [list]);
  /** A symbol of the coin filter as its rows show it */
  const coinLabel = (symbol: string) => {
    const item = list?.find((s) => s.symbol === symbol);
    return item ? coinOf(item) : symbol;
  };
  const tfs = useMemo(() => [...new Set((list ?? []).map((s) => s.interval as string))].sort((a, b) => minutes(a) - minutes(b)), [list]);
  // A filter whose value no longer exists (its last result was deleted) falls back to "all"
  const indNow = groups.some((g) => g.id === ind) ? ind : "";
  const coinNow = coins.includes(coin) ? coin : "";
  const tfNow = tfs.includes(tf) ? tf : "";

  const shown = useMemo(() => (list ?? [])
    .filter((s) => (!indNow || s.indicatorId === indNow) && (!coinNow || s.symbol === coinNow) && (!tfNow || s.interval === tfNow) && (!bestOnly || bestIds.has(s.id)))
    .sort((a, b) => sortValue(b, sort) - sortValue(a, sort) || b.result.totalReturnPct - a.result.totalReturnPct),
  [list, indNow, coinNow, tfNow, bestOnly, bestIds, sort]);

  const viewing = useMemo(() => (viewId ? list?.find((s) => s.id === viewId) ?? null : null), [viewId, list]);
  const viewSetup = useMemo(() => (viewing ? savedView(viewing) : null), [viewing]);

  const act = (work: Promise<unknown>) => work.then(reload).catch((err) => setError(err instanceof Error ? err.message : String(err)));
  const openOnChart = (item: SavedStrategy) => {
    if (isForex(item)) {
      const d = item.data;
      const ok = openOnForex({
        pair: item.symbol, tf: item.interval, indicatorId: item.indicatorId, params: item.params, config: item.config,
        range: d.kind === "range" ? { start: d.start, end: d.toNow ? null : d.end } : undefined,
      });
      if (ok) router.push("/forex");
      else setError("เปิดผลนี้ที่กราฟ Forex ไม่ได้ — คู่เงินหรือ timeframe ไม่รองรับแล้ว");
      return;
    }
    requestOpen(item.id);
    router.push("/klines");
  };
  /** The lab opens with this indicator, its saved settings (and its trend filter) on its coin + timeframe — add more there */
  const toLab = (item: SavedStrategy) => {
    const f = item.config.htf;
    if (isForex(item)) {
      // The Forex lab takes the spread of each pair from the Forex chart page, not the fee saved with this result
      sendToFxLab((cur) => ({
        pick: "custom", ids: [item.indicatorId], coins: [item.symbol], tfs: [item.interval],
        override: { name: item.name, params: { ...(f?.enabled ? f.params : {}), [item.indicatorId]: item.params }, config: item.config },
        ...(f?.enabled ? { filterOn: true, filters: [f.indicator], htfTfs: [f.interval] } : { filterOn: false }),
        period: cur.period,
      }));
      router.push("/forex/lab");
      return;
    }
    sendToLab((cur) => ({
      source: "binance", pick: "custom", ids: [item.indicatorId], coins: [item.symbol],
      tfs: LAB_TFS.includes(item.interval) ? [item.interval] : cur.tfs,
      override: { name: item.name, params: { ...(f?.enabled ? f.params : {}), [item.indicatorId]: item.params }, config: item.config },
      ...(f?.enabled ? { filterOn: true, filters: [f.indicator], htfTfs: [f.interval] } : { filterOn: false }),
    }));
    router.push("/klines/lab");
  };
  const makeDefault = (id: string | null) => {
    setDefaultId(id);
    setDb((prev) => (prev ? { ...prev, defaultId: id } : prev));
  };
  const detailOf = (item: SavedStrategy) => (
    <Detail
      item={item}
      isDefault={item.id === defaultId}
      onView={() => setViewId(item.id)}
      onOpen={() => openOnChart(item)}
      onLab={() => toLab(item)}
      onDefault={() => makeDefault(item.id === defaultId ? null : item.id)}
      onRemove={() => { setOpen(null); void act(removeSaved(item.id)); }}
      onRename={(name) => void act(updateSaved(item.id, { name }))}
    />
  );
  /** Name cell: the indicator, a custom name, the marks and the settings changed from the defaults */
  const nameOf = (item: SavedStrategy) => {
    const def = getIndicator(item.indicatorId);
    const name = indicatorName(item);
    const tuned = tunedText(item);
    return (
      <span className="block min-w-0 space-y-0.5">
        <span className="flex items-center gap-1.5">
          {def && <SourceBadge source={sourceOf(def)} />}
          <span className="truncate text-[11px] font-semibold">{name}</span>
          {isForex(item) && <span className="shrink-0 rounded-sm border px-1 text-[9px] font-medium text-muted-foreground">Forex</span>}
          {bestIds.has(item.id) && <Star size={11} weight="fill" className="shrink-0 text-warn" aria-label="ผลดีที่สุดของ indicator นี้" />}
          {item.id === defaultId && <span className="shrink-0 rounded-sm bg-primary px-1 text-[9px] font-semibold text-primary-foreground">หน้าแรก</span>}
        </span>
        {(item.name !== name || tuned) && (
          <span className="block truncate text-[10px] text-muted-foreground" title={tuned || undefined}>
            {item.name !== name && <span className="font-medium text-foreground">{item.name}</span>}{item.name !== name && tuned && " · "}{tuned}
          </span>
        )}
      </span>
    );
  };

  return (
    <div className="min-h-[calc(100dvh-var(--shell))] bg-background text-foreground">
      <PageHeader
        className="max-w-[1400px]"
        title="ตารางเทียบผล"
        sub="ผลที่บันทึกไว้ทั้งหมด เทียบกันในตารางเดียว"
        back={
          <Link href="/saved" className={headerAction} aria-label="กลับไปที่บันทึกไว้" title="กลับไปที่บันทึกไว้">
            <ArrowLeft size={16} />
          </Link>
        }
      />

      <main className="mx-auto max-w-[1400px] space-y-3 px-3 py-4 lg:px-4">
        {error && (
          <div className="flex items-start gap-2 border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            <Warning size={14} className="mt-0.5 shrink-0" />
            <span className="flex-1">{error}</span>
            <button type="button" onClick={() => setError(null)} aria-label="ปิด"><X size={14} /></button>
          </div>
        )}

        {list === null ? (
          <p className="py-10 text-center text-xs text-muted-foreground">กำลังโหลด…</p>
        ) : list.length === 0 ? (
          <div className="grid place-items-center gap-3 border border-dashed px-4 py-12 text-center">
            <Table size={28} className="text-muted-foreground" />
            <p className="text-sm font-semibold">ยังไม่มีผลที่บันทึก</p>
            <p className="max-w-md text-[11px] leading-relaxed text-muted-foreground">บันทึกผลจากห้องทดสอบหรือหน้ากราฟ แล้วผลทั้งหมดจะมาเทียบกันในตารางนี้</p>
            <Link href="/klines/lab" className="inline-flex h-9 items-center gap-1.5 bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90"><Flask size={14} /> ไปห้องทดสอบ</Link>
          </div>
        ) : (
          <>
            {/* Filters */}
            <div className="flex flex-wrap items-center gap-1.5 border bg-card p-2">
              <select value={indNow} onChange={(e) => setInd(e.target.value)} aria-label="Indicator" className={cn(selectClass, "flex-1 basis-44")}>
                <option value="">ทุก indicator ({groups.length})</option>
                {groups.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.items.length})</option>)}
              </select>
              <select value={coinNow} onChange={(e) => setCoin(e.target.value)} aria-label="เหรียญ" className={cn(selectClass, "basis-28")}>
                <option value="">{hasForex ? "ทุกเหรียญ / คู่เงิน" : "ทุกเหรียญ"}</option>
                {coins.map((c) => <option key={c} value={c}>{coinLabel(c)}</option>)}
              </select>
              <select value={tfNow} onChange={(e) => setTf(e.target.value)} aria-label="Timeframe" className={cn(selectClass, "basis-24")}>
                <option value="">ทุก TF</option>
                {tfs.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="เรียงตาม" className={cn(selectClass, "basis-40")}>
                {SORTS.map((s) => <option key={s.value} value={s.value}>เรียงตาม: {s.label}</option>)}
              </select>
              <button type="button" aria-pressed={bestOnly} onClick={() => setBestOnly((v) => !v)} title="แสดงเฉพาะผลที่กำไรสูงสุดของแต่ละ indicator"
                className={cn("inline-flex h-9 shrink-0 items-center gap-1 border px-2.5 text-[11px] font-medium", bestOnly ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                <Star size={12} weight="fill" className={bestOnly ? undefined : "text-warn"} /> เฉพาะดีสุดของแต่ละ indicator
              </button>
            </div>
            <p className="text-[10px] text-muted-foreground">
              แสดง {shown.length} จาก {list.length} ผล · <Star size={10} weight="fill" className="inline align-[-1px] text-warn" /> = กำไรสูงสุดของ indicator นั้น · แตะแถวเพื่อดูค่าที่ตั้ง กราฟ และจัดการผลนั้น
            </p>

            {shown.length === 0 && <p className="border border-dashed py-8 text-center text-xs text-muted-foreground">ไม่มีผลที่ตรงกับตัวกรอง</p>}

            {/* Desktop: table */}
            {shown.length > 0 && (
              <div className="hidden overflow-x-auto border bg-card md:block">
                <table className="w-full text-[11px] tabular-nums">
                  <thead className="border-b bg-muted/40 text-[10px] text-muted-foreground">
                    <tr>
                      <th className="w-8 px-2 py-1.5 text-center font-medium">#</th>
                      <th className="px-2 py-1.5 text-left font-medium">Indicator · ค่าที่ปรับ</th>
                      <th className="px-2 py-1.5 text-left font-medium">{hasForex ? "เหรียญ / คู่เงิน" : "เหรียญ"}</th>
                      <th className="px-2 py-1.5 text-left font-medium">TF</th>
                      <th className="px-2 py-1.5 text-left font-medium">ข้อมูล</th>
                      <th className="px-2 py-1.5 text-left font-medium">ตัวกรอง</th>
                      <th className="px-2 py-1.5 text-right font-medium">กำไร</th>
                      <th className="px-2 py-1.5 text-right font-medium">ซื้อถือ</th>
                      <th className="px-2 py-1.5 text-right font-medium">Max DD</th>
                      <th className="px-2 py-1.5 text-right font-medium">ชนะ</th>
                      <th className="px-2 py-1.5 text-right font-medium">PF</th>
                      <th className="px-2 py-1.5 text-right font-medium">เทรด</th>
                      <th className="px-2 py-1.5 text-left font-medium">กำไรสะสม</th>
                      <th className="w-8" />
                    </tr>
                  </thead>
                  {shown.map((item, i) => {
                    const r = item.result;
                    const isOpen = open === item.id;
                    const filter = filterOf(item);
                    return (
                      <tbody key={item.id} className="border-b last:border-b-0">
                        <tr onClick={() => setOpen(isOpen ? null : item.id)} aria-expanded={isOpen}
                          className={cn("cursor-pointer hover:bg-muted/40", isOpen && "bg-muted/40")}>
                          <td className={cn("px-2 py-2 text-center", i < 3 ? "font-bold" : "text-muted-foreground")}>{i + 1}</td>
                          <td className="max-w-[280px] px-2 py-2">{nameOf(item)}</td>
                          <td className="px-2 py-2 font-semibold">{coinOf(item)}</td>
                          <td className="px-2 py-2">{item.interval}</td>
                          <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">{dataLabel(item.data)}</td>
                          <td className="max-w-[170px] px-2 py-2">
                            {filter ? <span className="inline-flex max-w-full items-center gap-1 text-primary"><Funnel size={10} className="shrink-0" /><span className="truncate">{filter}</span></span> : <span className="text-muted-foreground">—</span>}
                          </td>
                          <td className={cn("px-2 py-2 text-right text-xs font-bold", toneClass(r.totalReturnPct))}>{fmtPct(r.totalReturnPct, 1)}</td>
                          <td className={cn("px-2 py-2 text-right", toneClass(r.buyAndHoldPct))}>{fmtPct(r.buyAndHoldPct, 1)}</td>
                          <td className="px-2 py-2 text-right text-down">−{r.maxDrawdownPct.toFixed(1)}%</td>
                          <td className="px-2 py-2 text-right">{r.winRate.toFixed(0)}%</td>
                          <td className="px-2 py-2 text-right">{fmtNum(r.profitFactor)}</td>
                          <td className="px-2 py-2 text-right text-muted-foreground">{r.totalTrades.toLocaleString()}</td>
                          <td className="px-2 py-2"><Sparkline values={r.spark} width={72} height={20} /></td>
                          <td className="px-2 py-2 text-muted-foreground"><CaretDown size={12} className={cn("transition-transform", isOpen && "rotate-180")} /></td>
                        </tr>
                        {isOpen && <tr><td colSpan={14} className="p-0">{detailOf(item)}</td></tr>}
                      </tbody>
                    );
                  })}
                </table>
              </div>
            )}

            {/* Mobile: one block per result */}
            {shown.length > 0 && (
              <ul className="divide-y border bg-card md:hidden">
                {shown.map((item, i) => {
                  const r = item.result;
                  const isOpen = open === item.id;
                  const filter = filterOf(item);
                  return (
                    <li key={item.id}>
                      <button type="button" onClick={() => setOpen(isOpen ? null : item.id)} aria-expanded={isOpen}
                        className={cn("flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-muted/40", isOpen && "bg-muted/40")}>
                        <span className={cn("w-5 shrink-0 self-start pt-0.5 text-center text-[11px] tabular-nums", i < 3 ? "font-bold" : "text-muted-foreground")}>{i + 1}</span>
                        <span className="min-w-0 flex-1 space-y-0.5">
                          {nameOf(item)}
                          <span className="flex flex-wrap items-center gap-x-2 text-[10px] tabular-nums text-muted-foreground">
                            <span className="font-medium text-foreground">{coinOf(item)} {item.interval}</span>
                            <span>{dataLabel(item.data)}</span>
                            {filter && <span className="inline-flex items-center gap-0.5 text-primary"><Funnel size={9} /> {filter}</span>}
                          </span>
                          <span className="flex flex-wrap gap-x-2 text-[10px] tabular-nums text-muted-foreground">
                            <span>ซื้อถือ <span className={toneClass(r.buyAndHoldPct)}>{fmtPct(r.buyAndHoldPct, 0)}</span></span>
                            <span>DD −{r.maxDrawdownPct.toFixed(0)}%</span>
                            <span>ชนะ {r.winRate.toFixed(0)}%</span>
                            <span>PF {fmtNum(r.profitFactor)}</span>
                            <span>{r.totalTrades} เทรด</span>
                          </span>
                        </span>
                        <span className={cn("shrink-0 text-right text-xs font-bold tabular-nums", toneClass(r.totalReturnPct))}>{fmtPct(r.totalReturnPct, 1)}</span>
                        <CaretDown size={12} className={cn("shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-180")} />
                      </button>
                      {isOpen && detailOf(item)}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </main>

      {/* Chart + summary of a saved result, run again from what was saved */}
      <Sheet
        open={!!viewing && !!viewSetup}
        onClose={() => setViewId(null)}
        className="sm:w-[min(1120px,96vw)] max-sm:max-h-[94dvh]"
        title={viewing ? <>{indicatorName(viewing)} <span className="font-normal text-muted-foreground">· {coinOf(viewing)} {viewing.interval}</span></> : ""}
        description={viewing ? `${filterOf(viewing) ? `กรองด้วย ${filterOf(viewing)}` : "ไม่ใช้ตัวกรอง"} · ${dataLabel(viewing.data)} · รันใหม่จากค่าที่บันทึกไว้บนข้อมูลช่วงเดิม` : undefined}
      >
        {viewing && viewSetup && (
          <BacktestView
            key={setupId(viewSetup)}
            setup={viewSetup}
            crypto={!isForex(viewing)}
            // A forex result is run again on the forex candles kept on this device (nothing is fetched)
            load={isForex(viewing) ? fxLoadBacktest : undefined}
            priceDigits={isForex(viewing) ? fxPair(viewing.symbol)?.digits : undefined}
            actions={() => (
              <Button variant="outline" size="lg" onClick={() => openOnChart(viewing)} title={isForex(viewing) ? "เปิดที่กราฟ Forex เพื่อปรับค่า" : "เปิดที่หน้ากราฟเพื่อปรับค่า แล้วบันทึกทับรายการนี้ได้"}>
                <ChartLineUp size={14} /> {isForex(viewing) ? "เปิดที่กราฟ Forex · แก้ไขค่า" : "เปิดที่หน้ากราฟ · แก้ไขค่า"}
              </Button>
            )}
          />
        )}
      </Sheet>
    </div>
  );
}
