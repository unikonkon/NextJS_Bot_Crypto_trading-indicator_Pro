/** Text of a notification (same for Web Push and Telegram) */
import type { HoldNow } from "@/lib/btc-hold";
import type { Side } from "@/lib/engine/types";
import { getIndicator } from "@/lib/engine/registry";
import { trailLevel } from "@/lib/trading/live";
import type { WatchEvent } from "./evaluate";
import { SIDE_TEXT, type AlertWatch, type LogSignal } from "./types";

export interface AlertMessage {
  title: string;
  body: string;
  /** Notifications with the same tag replace each other on the device */
  tag: string;
  /** Page opened by a tap */
  path: string;
}

export function fmtPrice(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (n >= 1) return n.toFixed(4).replace(/\.?0+$/, "");
  return n.toPrecision(4);
}

/** "เข้า Long", "ปิด Short", "กลับเป็น Short" */
export function moveText(from: Side | null, to: Side | null): string {
  if (to && from) return `กลับเป็น ${SIDE_TEXT(to)}`;
  if (to) return `เข้า ${SIDE_TEXT(to)}`;
  return `ปิด ${SIDE_TEXT(from)}`;
}

/** "+0.85%", "−1.25%" */
export function fmtSigned(pct: number): string {
  return `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct).toFixed(2)}%`;
}

/**
 * Notification text is one colour, so the colour comes from an emoji: green ▲ for a gain, red ▼ for a loss.
 */
const mark = (pct: number) => (pct > 0 ? "🟢▲" : pct < 0 ? "🔴▼" : "⚪");

/**
 * One line with what the alert means in money terms: the position it closed ("ไม้นี้") and the strategy's
 * running result since the server started following it ("รวม"). null when there is nothing to say yet.
 */
export function resultLine(e: Pick<WatchEvent, "closed" | "stats">): string | null {
  const s = e.stats;
  if (e.closed) return `${mark(e.closed.pct)} ไม้นี้ ${fmtSigned(e.closed.pct)} · ${mark(s.pct)} รวม ${fmtSigned(s.pct)} (${s.trades} ไม้)`;
  if (s.trades > 0) return `${mark(s.pct)} รวม ${fmtSigned(s.pct)} (${s.trades} ไม้ ชนะ ${s.wins})`;
  return null;
}

export function watchName(w: AlertWatch): string {
  return getIndicator(w.preset.indicatorId)?.name ?? w.preset.indicatorName;
}

export function signalMessage(w: AlertWatch, e: WatchEvent): AlertMessage {
  const p = w.preset;
  const lines = [
    `${watchName(w)} · ${w.market === "spot" ? "Spot" : "Futures"}`,
    `ราคาตอนนี้ ${fmtPrice(e.price)} · ${SIDE_TEXT(e.from)} → ${SIDE_TEXT(e.to)}`,
  ];
  const result = resultLine(e);
  if (result) lines.push(result);
  if (e.to && e.stops) {
    const trail = trailLevel(e.stops, e.to, e.price);
    const parts = [
      e.stops.sl !== null ? `SL ${fmtPrice(e.stops.sl)}` : "",
      e.stops.tp !== null ? `TP ${fmtPrice(e.stops.tp)}` : "",
      trail !== null ? `Trailing เริ่มที่ ${fmtPrice(trail)}` : "",
    ].filter(Boolean);
    if (parts.length) lines.push(parts.join(" · "));
  }
  const reason = e.ev.reason?.trim();
  if (reason) lines.push(reason.length > 160 ? `${reason.slice(0, 157)}…` : reason);
  return {
    title: `${p.symbol} ${p.interval} · ${moveText(e.from, e.to)}`,
    body: lines.join("\n"),
    tag: `${w.id}-${e.ev.lastClosedTime}`,
    path: "/alerts",
  };
}

/** The same alert as data, kept in the log */
export function signalData(w: AlertWatch, e: WatchEvent): LogSignal {
  return {
    symbol: w.preset.symbol, interval: w.preset.interval, name: watchName(w), market: w.market,
    from: e.from, to: e.to, price: e.price,
    sl: e.to ? e.stops?.sl ?? null : null,
    tp: e.to ? e.stops?.tp ?? null : null,
    htf: e.ev.htfLabel && e.ev.htfState !== null ? { label: e.ev.htfLabel, state: e.ev.htfState } : null,
    ...(e.closed ? { closedPct: e.closed.pct } : {}),
    total: e.stats,
  };
}

export function failureMessage(w: AlertWatch, error: string): AlertMessage {
  return {
    title: `${w.preset.symbol} ${w.preset.interval} · เฝ้าสัญญาณไม่ได้`,
    body: `${watchName(w)}\nตรวจไม่สำเร็จหลายรอบติดกัน: ${error}\nระบบจะลองใหม่เป็นระยะ`,
    tag: `${w.id}-error`,
    path: "/alerts",
  };
}

/** Lines of coins in one notification: a phone shows a few, and a push message may not be larger than 4 KB */
const MAX_LINES = 8;
const coinText = (symbol: string) => symbol.replace(/USDT$/, "");

/** BTC crossed the line that decides for a whole set of coins */
export function holdMessage(w: AlertWatch, now: HoldNow): AlertMessage {
  const { length, coins } = w.btcHold!;
  const names = coins.map(coinText);
  return {
    title: `BTCUSDT 1d · ${now.above ? "ขึ้นเหนือ" : "ลงต่ำกว่า"}เส้น ${length} วัน`,
    body: [
      watchName(w),
      now.above ? `🟢 กฎนี้ให้ซื้อทั้งชุด ${coins.length} เหรียญ เหรียญละเท่ากัน` : `🔴 กฎนี้ให้ขายทั้งชุด ${coins.length} เหรียญ ถือเงินสด`,
      `BTC ปิดที่ ${fmtPrice(now.close)} · เส้นอยู่ที่ ${fmtPrice(now.line)} (${fmtSigned(now.gap)})`,
      names.length > MAX_LINES ? `${names.slice(0, MAX_LINES).join(" ")} และอีก ${names.length - MAX_LINES}` : names.join(" "),
    ].join("\n"),
    tag: `${w.id}-${now.day.time}`,
    path: "/alerts",
  };
}

/** Several coins of one basket in the same round: a single notification, a line per coin */
export function basketMessage(w: AlertWatch, signals: { unit: AlertWatch; event: WatchEvent }[], errors: { unit: AlertWatch; error: string }[]): AlertMessage {
  const opened = signals.filter((s) => s.event.to).length;
  const closed = signals.length - opened;
  const what = [opened ? `เข้า ${opened}` : "", closed ? `ปิด ${closed}` : "", errors.length ? `เฝ้าไม่ได้ ${errors.length}` : ""].filter(Boolean).join(" · ");
  const lines = [
    ...signals.map(({ unit, event: e }) => `${coinText(unit.preset.symbol)} ${moveText(e.from, e.to)} ที่ ${fmtPrice(e.price)}${e.closed ? ` ${mark(e.closed.pct)} ${fmtSigned(e.closed.pct)}` : ""}`),
    ...(errors.length ? [`เฝ้าไม่ได้: ${errors.map((e) => coinText(e.unit.preset.symbol)).join(", ")} (${errors[0].error.slice(0, 120)})`] : []),
  ];
  const shown = lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES - 1), `และอีก ${lines.length - MAX_LINES + 1} เหรียญ ดูในแอป`] : lines;
  return {
    title: `${w.preset.interval} · ${what} เหรียญ`,
    body: [`${watchName(w)} · ${w.market === "spot" ? "Spot" : "Futures"}`, ...shown].join("\n"),
    tag: `${w.id}-${signals[0]?.event.ev.lastClosedTime ?? "error"}`,
    path: "/alerts",
  };
}
