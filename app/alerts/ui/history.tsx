"use client";

/**
 * "แจ้งเตือนล่าสุด" — the alerts the server sent, readable as positions: filter by strategy, see what each
 * entry has made so far (or made, once an exit alert closed it), open a row for the details.
 */
import { useMemo, useState, type ReactNode } from "react";
import { BellSimpleSlash, CaretDown, Funnel, PaperPlaneTilt, SignOut, TrendDown, TrendUp, Warning, X } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { buildHistory, totalsOf, type HistoryGroup, type HistoryRow } from "@/lib/alerts/history";
import { SIDE_TEXT, type AlertsView } from "@/lib/alerts/types";
import { INTERVAL_MINUTES, type Interval } from "@/lib/types/kline";
import { fmtPct, fmtPrice, toneClass } from "@/app/klines/lib/format";
import { Empty, Section, fmtTime } from "@/app/trading/Binance/ui/parts";
import { deliveryText } from "./channels";

type Watch = AlertsView["watches"][number];

/** "3 วัน 4 ชม.", "2 ชม. 15 นาที", "8 นาที" */
function fmtSpan(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), min = m % 60;
  if (d > 0) return `${d} วัน${h ? ` ${h} ชม.` : ""}`;
  if (h > 0) return `${h} ชม.${min ? ` ${min} นาที` : ""}`;
  return `${min} นาที`;
}

/** Rows shown at first and added by "show more" */
const PAGE = 12;

const shortTime = (ts: number) => fmtTime(ts).replace(/:\d\d$/, "");
const HTF_STATE = (s: number) => (s > 0 ? "ขาขึ้น · เปิดได้เฉพาะ Long" : s < 0 ? "ขาลง · เปิดได้เฉพาะ Short" : "ยังไม่ทราบทิศ");

/** The three things the list can be narrowed by; they combine (strategy AND coin AND timeframe) */
type Facet = "name" | "symbol" | "interval";
type Picks = Record<Facet, string | null>;
const FACETS: { key: Facet; label: string }[] = [
  { key: "name", label: "กลยุทธ์" },
  { key: "symbol", label: "เหรียญ" },
  { key: "interval", label: "แท่งเทียน" },
];
const NO_PICKS: Picks = { name: null, symbol: null, interval: null };

/** Test messages belong to no strategy: they show only while nothing is filtered */
function matches(r: HistoryRow, p: Picks): boolean {
  return FACETS.every((f) => p[f.key] === null || r.tags?.[f.key] === p[f.key]);
}

function Chip({ active, dim, onClick, children }: { active: boolean; dim?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick}
      className={cn(
        "flex h-8 shrink-0 items-center gap-1.5 border px-2.5 text-xs transition-colors",
        active ? "border-primary bg-primary/15 font-semibold text-primary" : "bg-background text-muted-foreground hover:text-foreground",
        dim && !active && "opacity-45",
      )}>
      {children}
    </button>
  );
}

function RowIcon({ r }: { r: HistoryRow }) {
  const box = "grid size-9 shrink-0 place-items-center rounded-lg";
  if (r.log.kind === "error") return <span className={cn(box, "bg-warn/15 text-warn")}><Warning size={17} weight="fill" /></span>;
  if (r.log.kind === "test") return <span className={cn(box, "bg-muted text-muted-foreground")}><PaperPlaneTilt size={17} /></span>;
  const to = r.log.above !== undefined ? (r.log.above ? "long" : null) : r.sig?.to;
  if (to === "long") return <span className={cn(box, "bg-up/15 text-up")}><TrendUp size={17} weight="bold" /></span>;
  if (to === "short") return <span className={cn(box, "bg-down/15 text-down")}><TrendDown size={17} weight="bold" /></span>;
  return <span className={cn(box, "bg-muted text-muted-foreground")}><SignOut size={17} /></span>;
}

/** The number at the end of a row: what the position of this alert has made */
function RowResult({ r }: { r: HistoryRow }) {
  const o = r.opened;
  const value = o ? o.pnlPct : r.closed?.pnlPct ?? null;
  const label = o
    ? o.status === "open" ? "ถืออยู่" : o.status === "closed" ? "ปิดแล้ว" : "ไม่ได้ตามต่อ"
    : r.closed ? (value === null ? "" : "ผลของไม้นี้") : "";
  if (!label && value === null) return null;
  return (
    <span className="shrink-0 text-right">
      {value !== null && <span className={cn("block text-sm font-bold tabular-nums", toneClass(value))}>{fmtPct(value)}</span>}
      <span className="flex items-center justify-end gap-1 text-[10px] text-muted-foreground">
        {o?.status === "open" && <span className="size-1.5 animate-pulse rounded-full bg-up" />}
        {label}
      </span>
    </span>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] text-muted-foreground">{label}</dt>
      <dd className="text-xs font-medium tabular-nums">{children}</dd>
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>
      {children}
    </div>
  );
}

function Details({ r, group, now, onFilter }: { r: HistoryRow; group: HistoryGroup | null; now: number; onFilter: (() => void) | null }) {
  const { log: l, sig, opened: o, closed: c } = r;
  const w: Watch | null = group?.watch ?? null;
  const ws = w && !w.paused && w.state?.primed ? w.state : null;
  return (
    <div className="space-y-3 border-t border-dashed bg-muted/30 px-3 py-3">
      {o && (
        <Block title="ไม้ที่เปิดจากแจ้งเตือนนี้">
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
            <Field label="ฝั่ง"><span className={o.side === "long" ? "text-up" : "text-down"}>{SIDE_TEXT(o.side)}</span></Field>
            <Field label="ราคาตอนแจ้งเข้า">{fmtPrice(o.price)}</Field>
            <Field label={o.status === "closed" ? "ราคาตอนแจ้งปิด" : "ราคาล่าสุด"}>{o.lastPrice !== null ? fmtPrice(o.lastPrice) : "—"}</Field>
            <Field label="กำไร / ขาดทุน">
              {o.pnlPct !== null ? <span className={toneClass(o.pnlPct)}>{fmtPct(o.pnlPct)}</span> : "—"}
            </Field>
            <Field label={o.status === "closed" ? "ถืออยู่นาน" : "ผ่านมาแล้ว"}>{fmtSpan((o.exitTime ?? now) - l.time)}</Field>
            <Field label="สถานะ">
              {o.status === "open" ? "ยังถืออยู่" : o.status === "closed" ? `ปิดเมื่อ ${shortTime(o.exitTime!)}` : "ไม่ได้ติดตามต่อ"}
            </Field>
            {sig?.sl != null && <Field label="Stop Loss">{fmtPrice(sig.sl)}</Field>}
            {sig?.tp != null && <Field label="Take Profit">{fmtPrice(sig.tp)}</Field>}
          </dl>
          {o.status === "untracked" && (
            <p className="text-[10px] leading-snug text-muted-foreground">
              ไม่มีแจ้งเตือนตอนปิดของไม้นี้ — กลยุทธ์ถูกลบหรือพักก่อนถึงจังหวะปิด จึงคิดกำไร / ขาดทุนให้ไม่ได้
            </p>
          )}
        </Block>
      )}

      {c && (
        <Block title="ไม้ที่ปิดด้วยแจ้งเตือนนี้">
          {c.entryPrice !== null ? (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
              <Field label="ฝั่ง"><span className={c.side === "long" ? "text-up" : "text-down"}>{SIDE_TEXT(c.side)}</span></Field>
              <Field label="ราคาตอนแจ้งเข้า">{fmtPrice(c.entryPrice)}</Field>
              <Field label="ราคาตอนแจ้งปิด">{sig ? fmtPrice(sig.price) : "—"}</Field>
              <Field label="กำไร / ขาดทุน">{c.pnlPct !== null ? <span className={toneClass(c.pnlPct)}>{fmtPct(c.pnlPct)}</span> : "—"}</Field>
              <Field label="ถืออยู่นาน">{c.entryTime !== null ? fmtSpan(l.time - c.entryTime) : "—"}</Field>
              <Field label="เข้าเมื่อ">{c.entryTime !== null ? shortTime(c.entryTime) : "—"}</Field>
            </dl>
          ) : (
            <p className="text-[11px] leading-snug text-muted-foreground">
              ปิด {SIDE_TEXT(c.side)} ที่ {sig ? fmtPrice(sig.price) : "—"} · ไม่มีแจ้งเตือนตอนเข้าของไม้นี้ในรายการ
              (กลยุทธ์ถืออยู่ก่อนเริ่มเฝ้า หรือเก่าเกินรายการที่เก็บไว้) จึงคิดกำไร / ขาดทุนให้ไม่ได้
            </p>
          )}
        </Block>
      )}

      {group && (
        <Block title="กลยุทธ์">
          <p className="text-xs">
            <b>{group.pair}</b> · {group.name}{sig && <> · {sig.market === "spot" ? "Spot" : "Futures"}</>}
          </p>
          {sig?.htf && (
            <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
              <Funnel size={11} className="shrink-0" /> ตัวกรอง {sig.htf.label} ตอนแจ้ง: <span className={sig.htf.state > 0 ? "text-up" : sig.htf.state < 0 ? "text-down" : ""}>{HTF_STATE(sig.htf.state)}</span>
            </p>
          )}
          <p className="text-[11px] text-muted-foreground">
            {!w ? "server เลิกเฝ้ากลยุทธ์นี้แล้ว"
              : w.paused ? "server พักการเฝ้ากลยุทธ์นี้อยู่"
              : ws && w.btcHold ? `server ยังเฝ้าอยู่ · ตอนนี้กฎนี้ให้${ws.target ? "ถือทั้งชุด" : "ถือเงินสด"}`
              : ws ? <>server ยังเฝ้าอยู่ · ตอนนี้{ws.target ? <> ถือ <b className={ws.target === "long" ? "text-up" : "text-down"}>{SIDE_TEXT(ws.target)}</b></> : " ว่าง รอสัญญาณ"}</>
              : "server ยังเฝ้าอยู่ · รอตรวจรอบแรก"}
          </p>
        </Block>
      )}

      <Block title="ข้อความที่ส่ง">
        <p className="whitespace-pre-line text-[11px] leading-relaxed text-muted-foreground">{l.body}</p>
        <p className={cn("text-[10px]", (!l.sent.push && !l.sent.telegram) || l.sent.failed ? "text-warn" : "text-muted-foreground")}>{deliveryText(l.sent)}</p>
      </Block>

      {onFilter && (
        <button type="button" onClick={onFilter} className="inline-flex h-8 items-center gap-1.5 border bg-background px-2.5 text-[11px] font-medium hover:bg-muted">
          <Funnel size={12} /> ดูเฉพาะ {r.tags ? `${r.tags.symbol} ${r.tags.interval} · ${r.tags.name}` : "กลยุทธ์นี้"}
        </button>
      )}
    </div>
  );
}

export function HistorySection({ view, priceOf, now }: {
  view: AlertsView;
  /** Latest price of a watch's symbol (null while unknown) */
  priceOf: (w: Watch) => number | null;
  now: number;
}) {
  const [pick, setPick] = useState<Picks>(NO_PICKS);
  const [openId, setOpenId] = useState<string | null>(null);
  /** Rows shown — the list grows on request instead of scrolling inside the page */
  const [limit, setLimit] = useState(PAGE);
  const choose = (next: Picks) => {
    setPick(next);
    setLimit(PAGE);
  };
  const history = useMemo(() => buildHistory(view.log, view.watches, priceOf), [view.log, view.watches, priceOf]);

  /** Values each filter offers: everything the log holds, in a steady order */
  const options = useMemo(() => {
    const of = (f: Facet) => [...new Set(history.rows.flatMap((r) => (r.tags ? [r.tags[f]] : [])))];
    return {
      name: of("name").sort((x, y) => x.localeCompare(y)),
      symbol: of("symbol").sort((x, y) => x.localeCompare(y)),
      interval: of("interval").sort((x, y) => (INTERVAL_MINUTES[x as Interval] ?? 1e9) - (INTERVAL_MINUTES[y as Interval] ?? 1e9)),
    };
  }, [history.rows]);
  // A chosen value can drop out of the log — that filter then shows everything again
  const active: Picks = {
    name: pick.name !== null && options.name.includes(pick.name) ? pick.name : null,
    symbol: pick.symbol !== null && options.symbol.includes(pick.symbol) ? pick.symbol : null,
    interval: pick.interval !== null && options.interval.includes(pick.interval) ? pick.interval : null,
  };
  const filtering = FACETS.some((f) => active[f.key] !== null);
  const rows = history.rows.filter((r) => matches(r, active));
  const totals = totalsOf(rows);
  const groupOf = (r: HistoryRow) => (r.group ? history.groups.find((g) => g.key === r.group) ?? null : null);
  const hasFilters = FACETS.some((f) => options[f.key].length > 0);

  return (
    <Section title="แจ้งเตือนล่าสุด" desc="สัญญาณที่ server ส่งออกไป ใหม่สุดอยู่บน · แตะรายการเพื่อดูรายละเอียด">
      {view.log.length === 0 ? (
        <Empty icon={<BellSimpleSlash size={22} />} title="ยังไม่มีแจ้งเตือน">เมื่อกลยุทธ์ที่เฝ้าอยู่เปลี่ยนสถานะ จะมีรายการขึ้นที่นี่</Empty>
      ) : (
        <div className="space-y-3">
          {hasFilters && (
            <div className="space-y-1.5">
              {FACETS.map((f) => (
                <div key={f.key} className="flex items-center gap-2">
                  <span className="w-[3.75rem] shrink-0 text-[11px] text-muted-foreground">{f.label}</span>
                  <div role="group" aria-label={`กรองตาม${f.label}`} className="-mr-4 flex min-w-0 flex-1 gap-1.5 overflow-x-auto pr-4 [scrollbar-width:none]">
                    <Chip active={active[f.key] === null} onClick={() => choose({ ...active, [f.key]: null })}>ทั้งหมด</Chip>
                    {options[f.key].map((v) => {
                      // How many rows this choice would give, with the other two filters as they are
                      const n = history.rows.filter((r) => matches(r, { ...active, [f.key]: v })).length;
                      return (
                        <Chip key={v} active={active[f.key] === v} dim={n === 0} onClick={() => choose({ ...active, [f.key]: active[f.key] === v ? null : v })}>
                          <span className="max-w-40 truncate">{v}</span>
                          <span className="tabular-nums opacity-70">{n}</span>
                        </Chip>
                      );
                    })}
                  </div>
                </div>
              ))}
              {filtering && (
                <p className="flex items-center gap-2 text-[11px] text-muted-foreground">
                  <span className="tabular-nums">แสดง {rows.length} จาก {history.rows.length} รายการ · ผลรวมด้านล่างนับเฉพาะที่กรองไว้</span>
                  <button type="button" onClick={() => choose(NO_PICKS)} className="ml-auto inline-flex h-7 shrink-0 items-center gap-1 px-1.5 font-medium text-foreground underline underline-offset-2 hover:text-primary">
                    <X size={11} /> ล้างตัวกรอง
                  </button>
                </p>
              )}
            </div>
          )}

          {totals.open + totals.closed > 0 && (
            <div>
              <dl className="grid grid-cols-3 divide-x overflow-clip rounded-lg border bg-background text-center">
                <div className="px-2 py-2">
                  <dt className="text-[10px] text-muted-foreground">ถืออยู่ {totals.open} ไม้</dt>
                  <dd className={cn("text-sm font-bold tabular-nums", totals.openPct !== null ? toneClass(totals.openPct) : "text-muted-foreground")}>
                    {totals.openPct !== null ? fmtPct(totals.openPct) : "—"}
                  </dd>
                </div>
                <div className="px-2 py-2">
                  <dt className="text-[10px] text-muted-foreground">ปิดแล้ว {totals.closed} ไม้</dt>
                  <dd className={cn("text-sm font-bold tabular-nums", totals.closed ? toneClass(totals.closedPct) : "text-muted-foreground")}>
                    {totals.closed ? fmtPct(totals.closedPct) : "—"}
                  </dd>
                </div>
                <div className="px-2 py-2">
                  <dt className="text-[10px] text-muted-foreground">ชนะ</dt>
                  <dd className="text-sm font-bold tabular-nums">{totals.closed ? `${totals.wins}/${totals.closed}` : "—"}</dd>
                </div>
              </dl>
              <p className="mt-1 text-[10px] leading-snug text-muted-foreground">
                กำไร / ขาดทุนคิดจากราคาในแจ้งเตือนตอนเข้า ถึงราคาในแจ้งเตือนตอนปิด (ไม้ที่ยังถือ = ถึงราคาล่าสุด) · รวมแบบทุกไม้ขนาดเท่ากัน ยังไม่หักค่าธรรมเนียม
              </p>
            </div>
          )}

          {rows.length === 0 && (
            <Empty title="ไม่มีรายการตรงกับตัวกรองนี้">ลองเปลี่ยนตัวกรอง หรือกด “ล้างตัวกรอง”</Empty>
          )}
          <ol className={cn("divide-y border", rows.length === 0 && "hidden")}>
            {rows.slice(0, limit).map((r) => {
              const l = r.log;
              const open = openId === l.id;
              const group = groupOf(r);
              return (
                <li key={l.id}>
                  <button type="button" aria-expanded={open} onClick={() => setOpenId(open ? null : l.id)}
                    className="flex w-full items-center gap-3 rounded-none px-3 py-2.5 text-left transition-colors hover:bg-muted/40">
                    <RowIcon r={r} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold">{l.title}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {r.sig ? <>{r.sig.name} · ที่ {fmtPrice(r.sig.price)}</> : l.body.split("\n")[0]}
                      </span>
                      <span className="block text-[10px] tabular-nums text-muted-foreground">{fmtTime(l.time)}</span>
                    </span>
                    <RowResult r={r} />
                    <CaretDown size={14} className={cn("shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
                  </button>
                  {open && <Details r={r} group={group} now={now} onFilter={r.tags && !FACETS.every((f) => active[f.key] === r.tags![f.key]) ? () => choose({ ...r.tags! }) : null} />}
                </li>
              );
            })}
          </ol>
          {rows.length > limit && (
            <button type="button" onClick={() => setLimit(limit + PAGE)}
              className="flex h-10 w-full items-center justify-center gap-1.5 border bg-background text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
              <CaretDown size={13} /> แสดงอีก {Math.min(PAGE, rows.length - limit)} รายการ <span className="tabular-nums opacity-70">(เหลือ {rows.length - limit})</span>
            </button>
          )}
        </div>
      )}
    </Section>
  );
}
