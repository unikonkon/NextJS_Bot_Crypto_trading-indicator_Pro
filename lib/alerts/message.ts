/** Text of a notification (same for Web Push and Telegram) */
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

export function watchName(w: AlertWatch): string {
  return getIndicator(w.preset.indicatorId)?.name ?? w.preset.indicatorName;
}

export function signalMessage(w: AlertWatch, e: WatchEvent): AlertMessage {
  const p = w.preset;
  const lines = [
    `${watchName(w)} · ${w.market === "spot" ? "Spot" : "Futures"}`,
    `ราคาตอนนี้ ${fmtPrice(e.price)} · ${SIDE_TEXT(e.from)} → ${SIDE_TEXT(e.to)}`,
  ];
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
