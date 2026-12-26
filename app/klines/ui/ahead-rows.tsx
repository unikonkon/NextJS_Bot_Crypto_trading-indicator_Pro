"use client";

import { CaretDoubleDown, CaretDoubleUp, CircleNotch } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Ahead, AheadWhen, PriceZone } from "@/lib/engine/ahead";
import type { TradeMode } from "@/lib/engine/types";
import { fmtDate, fmtDay, fmtPct, fmtPrice } from "../lib/format";

const DAY = 86_400_000;
const TOUCH: Record<string, string> = { stopLoss: "ตัดขาดทุน", trailing: "Trailing stop", takeProfit: "ทำกำไร", liquidation: "เงินหมด" };

/** Why a filter keeps the strategy from acting on a signal: "trend" / "btc", null = it does not */
export type Blocked = { up: "trend" | "btc" | null; down: "trend" | "btc" | null };

const sameDay = (a: number, b: number) => fmtDay(a) === fmtDay(b);

/** A price read off the simulations: three figures are all it is good for */
const rough = (n: number) => Number(n.toPrecision(3)).toLocaleString("en-US", { maximumSignificantDigits: 3 });

function zoneText(z: PriceZone): { lead: string; price: string | null; edge: number | null } {
  if (z.touch) {
    const p = z.from ?? z.to;
    return { lead: "ทันทีที่ราคาแตะ", price: p === null ? null : fmtPrice(p), edge: p };
  }
  if (z.from !== null && z.to !== null) return { lead: "เมื่อแท่งปิดระหว่าง", price: `${fmtPrice(z.from)} – ${fmtPrice(z.to)}`, edge: null };
  if (z.from !== null) return { lead: "เมื่อแท่งปิดเหนือ", price: fmtPrice(z.from), edge: z.from };
  if (z.to !== null) return { lead: "เมื่อแท่งปิดต่ำกว่า", price: fmtPrice(z.to), edge: z.to };
  return { lead: "เมื่อแท่งนี้ปิด ไม่ว่าราคาไหน", price: null, edge: null };
}

function Zone({ zone, now, head }: { zone: PriceZone; now: number; head: ReactNode }) {
  const t = zoneText(zone);
  return (
    <p className="flex flex-wrap items-baseline gap-x-1.5 leading-snug">
      {head ?? <span className="text-xs text-muted-foreground">หรือ</span>}
      <span className="text-xs text-muted-foreground">{t.lead}</span>
      {t.price && <b className="text-base tabular-nums">{t.price}</b>}
      {t.edge !== null && <span className="text-xs tabular-nums text-muted-foreground">{fmtPct((t.edge / now - 1) * 100, 1)}</span>}
      {zone.touch && <span className="text-xs text-muted-foreground">({TOUCH[zone.touch]})</span>}
    </p>
  );
}

/**
 * When it is likely: the middle date, then the span that holds half of the simulations. The point moves with every
 * candle, so where it is likely to be by then is said as well when that is not `edge`, the price of this candle.
 */
function When({ when, ahead, edge }: { when: AheadWhen; ahead: Ahead; edge: number | null }) {
  const last = when.late ?? ahead.horizon;
  // Hours matter only while it is a matter of a few days
  const show = (t: number) => (last - ahead.barClose < 4 * DAY ? fmtDate(t) : fmtDay(t));
  if (when.mid === null) {
    return (
      <p className="text-xs leading-snug text-muted-foreground">
        น่าจะ<b className="text-foreground">หลัง {fmtDay(ahead.horizon)}</b>
        {when.early !== null ? ` · 1 ใน 4 ของกรณีเกิดก่อน ${fmtDay(when.early)}` : ""}
      </p>
    );
  }
  const early = when.early ?? when.mid;
  return (
    <p className="text-xs leading-snug text-muted-foreground">
      น่าจะ<b className="tabular-nums text-foreground">{when.mid <= ahead.barClose ? "ตอนแท่งนี้ปิด" : `ราว ${show(when.mid)}`}</b>
      {when.mid > ahead.barClose && edge !== null && when.price !== null && Math.abs(when.price / edge - 1) > 0.005 && ` โดยจุดนี้น่าจะขยับมาแถว ${rough(when.price)}`}
      <span className="block tabular-nums">
        {when.late === null ? `1 ใน 4 ของกรณีเกิดก่อน ${show(early)}`
          : show(early) === show(when.late) ? null
          : `ครึ่งหนึ่งของกรณีอยู่ในช่วง ${show(early)} – ${sameDay(early, when.late) ? show(when.late).split(", ").pop() : show(when.late)}`}
      </span>
    </p>
  );
}

function Row({ dir, ahead, trades, blocked }: { dir: "up" | "down"; ahead: Ahead; trades?: TradeMode; blocked: Blocked }) {
  const up = dir === "up";
  const m = ahead[dir];
  const own = up ? "long" : "short";
  const word = up ? "ซื้อ" : "ขาย";
  const aside = ahead.held === own ? null : up ? (ahead.held === "short" ? "ปิด Short" : trades === "short" ? "ปิด Short" : null)
    : ahead.held === "long" ? null : trades !== "long" ? "เปิด Short" : null;
  const why = blocked[dir];
  const filter = why === "btc" ? `BTC ยังอยู่${up ? "ใต้" : "เหนือ"}ค่าเฉลี่ย 200 วัน` : `ตัวกรองเทรนด์ยังเป็น${up ? "ขาลง" : "ขาขึ้น"}`;

  const head = (
    <span className="text-sm font-semibold">
      <span className={up ? "text-up" : "text-down"}>{word}</span>
      {aside && <span className="ml-1 text-xs font-normal text-muted-foreground">({aside})</span>}
    </span>
  );
  /** Nothing to put a price on: what this side means now, beside its name */
  const plain = (text: string) => <p className="flex flex-wrap items-baseline gap-x-1.5 leading-snug">{head}<span className="text-xs text-muted-foreground">{text}</span></p>;
  const idle = up ? "ยังไม่ได้เปิด Short จึงไม่มีอะไรให้ซื้อคืน" : "ยังไม่ได้ถือ จึงไม่มีอะไรให้ขาย";

  let body: ReactNode;
  if (ahead.held === own) {
    body = plain(`ถือ ${up ? "Long" : "Short"} อยู่แล้ว ${up ? "ราคาขึ้น" : "ราคาลง"}ก็ถือต่อ`);
  } else if (!m.possible && !m.signal) {
    body = plain(idle);
  } else {
    const inside = m.zones.find((z) => z.inside);
    const price = m.zones.length ? m.zones : m.signal ? [m.signal] : [];
    const typical = m.when?.price ?? null;
    body = (
      <>
        {price.map((z, i) => <Zone key={i} zone={z} now={ahead.price} head={i ? null : head} />)}
        {inside && !inside.touch && (inside.from !== null || inside.to !== null) && (
          <p className="text-xs font-medium text-warn">ราคาตอนนี้เข้าเงื่อนไขแล้ว รอแท่งปิด ถ้าหลุดก่อน สัญญาณจะหายไป</p>
        )}
        {m.possible && !price.length && (
          <>
            {typical === null ? <p className="leading-snug">{head}</p> : (
              <p className="flex flex-wrap items-baseline gap-x-1.5 leading-snug">
                {head}
                <span className="text-xs text-muted-foreground">เมื่อราคาอยู่แถว</span>
                <b className="text-base tabular-nums">{rough(typical)}</b>
                <span className="text-xs tabular-nums text-muted-foreground">{fmtPct((typical / ahead.price - 1) * 100, 1)}</span>
              </p>
            )}
            <p className="text-xs leading-snug text-muted-foreground">
              {m.already && why ? <span className="text-warn">สัญญาณ{word}เกิดไปแล้ว แต่{why === "btc" ? " " : ""}{filter} จึงยังไม่{word}</span>
                : m.already ? `สัญญาณ${word}รอบก่อนผ่านไปแล้ว รอรอบใหม่`
                : `แท่งนี้ยังไปไม่ถึงจุด${word}${typical !== null ? " ราคานี้ประเมินจากการจำลอง" : ""}`}
            </p>
          </>
        )}
        {m.possible && m.signal && <p className="text-xs leading-snug text-warn">{why ? filter : "เงื่อนไขอื่นของกลยุทธ์ยังไม่ครบ"} ถึงราคาแล้วก็ยังไม่{word}</p>}
        {!m.possible ? (
          <p className="text-xs leading-snug text-muted-foreground">{idle}</p>
        ) : m.when && !(why === "btc" && m.when.mid === null) ? <When when={m.when} ahead={ahead} edge={m.zones.length === 1 && !m.zones[0].touch ? m.zones[0].from ?? m.zones[0].to : null} />
          : <p className="text-xs leading-snug text-muted-foreground">{why === "btc" ? "ยังบอกวันไม่ได้ ต้องรอ BTC ก่อน" : "ประเมินวันไม่ได้ กลยุทธ์นี้คำนวณช้า หรือแท่งน้อยเกินไป"}</p>}
      </>
    );
  }

  const Icon = up ? CaretDoubleUp : CaretDoubleDown;
  return (
    <div className="flex min-w-0 gap-2.5 px-4 py-2.5">
      <Icon size={16} weight="bold" className={cn("mt-1 shrink-0", up ? "text-up" : "text-down")} />
      <div className="min-w-0 flex-1 space-y-0.5">{body}</div>
    </div>
  );
}

/**
 * The next move of the strategy, both ways: the price that makes it act and when that is likely.
 * `ahead`: undefined = being worked out, null = cannot be worked out on this data.
 */
export function AheadRows({ ahead, trades, blocked, closing, only }: {
  ahead: Ahead | null | undefined;
  trades?: TradeMode;
  blocked: Blocked;
  /** The candle in progress when the data was loaded: when it closes */
  closing: number | null;
  /** The signal has just appeared on the candle in progress: only that side is worth reading until it closes */
  only: "up" | "down" | null;
}) {
  if (!ahead) {
    return (
      <p className={cn("flex items-center gap-2 border-t border-inherit px-4 py-3 text-xs text-muted-foreground", ahead === undefined && "min-h-40 sm:min-h-28")}>
        {ahead === undefined
          ? <><CircleNotch size={14} className="shrink-0 animate-spin" /> กำลังคำนวณราคาและวันของสัญญาณถัดไป…</>
          : "คำนวณสัญญาณถัดไปบนข้อมูลชุดนี้ไม่ได้ แท่งน้อยเกินไป หรือกลยุทธ์นี้ใช้เวลาคำนวณนานเกินไป"}
      </p>
    );
  }
  return (
    <div className="border-t border-inherit">
      <div className={cn("grid divide-y divide-border", !only && "sm:grid-cols-2 sm:divide-x sm:divide-y-0")}>
        {(only ? [only] : (["up", "down"] as const)).map((d) => <Row key={d} dir={d} ahead={ahead} trades={trades} blocked={blocked} />)}
      </div>
      <p className="px-4 pb-2.5 text-[11px] leading-snug text-muted-foreground">
        {closing !== null ? `ราคาใช้กับแท่งที่ปิด ${fmtDate(closing)} แท่งถัดไปคิดใหม่` : "ราคาใช้กับแท่งถัดไป แล้วคิดใหม่ทุกแท่ง"}
        {ahead.sims > 0 && " · วันที่เป็นการประมาณจากการจำลอง ไม่ใช่คำทำนาย"}
      </p>
    </div>
  );
}
