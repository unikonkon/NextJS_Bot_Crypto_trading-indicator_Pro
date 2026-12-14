/**
 * Forex signal alerts: the server follows a strategy on closed forex candles and notifies when the position
 * it holds changes. Server only.
 *
 * The same idea as the crypto alerts (lib/alerts) with its own watch list, state and log, and what forex
 * needs on top: candles from the forex data provider, the trading week, pips. It reuses the crypto alerts'
 * storage (same Upstash database, other keys), their delivery channels (Web Push devices, Telegram chats)
 * and the live evaluation of the engine. Nothing is traded.
 */
import { HTF_MINUTES, type Side } from "@/lib/engine/types";
import { normalizeHtf } from "@/lib/engine/htf";
import { getIndicator, htfApplies, htfIndicator, htfWarmupBars, normalizeParams } from "@/lib/engine/registry";
import { LIVE_EVAL_BARS, barsNeeded, evaluateLive, presetBlocker, splitClosed, stopsFor, usesLiveStops, type LiveEval, type LiveStops } from "@/lib/trading/live";
import { pnlPct } from "@/lib/alerts/history";
import { fmtSigned, moveText, type AlertMessage } from "@/lib/alerts/message";
import { deliver } from "@/lib/alerts/notify";
import { K, asChannels, asLog, asStates, asWatches, kvGet, kvLock, kvSet, kvUnlock } from "@/lib/alerts/store";
import { MAX_LOG, NO_STATS, SIDE_TEXT, type AlertLog, type AlertWatch, type AlertsView, type LogSignal, type WatchState, type WatchStats } from "@/lib/alerts/types";
import type { KlineData } from "@/lib/types/kline";
import { FX_ALERT_TFS, FX_BASE, FX_MAX_WATCHES, FX_TF_MINUTES, aggregateRows, fxBarEnd, fxKlines, type FxRow, type FxTf } from "./bars";
import { isFxOpen, nextFxOpen } from "./calendar";
import { fxUsable } from "./indicators";
import { fmtFx, fmtPips, fxPair, type FxPair } from "./pairs";
import { FxDataError, fxLatest } from "./twelve";
import { FX_USAGE_KEY, asFxUsage, settleFxCredits, type FxDayUsage } from "./usage";

export const FXK = { watches: "fx:watches", state: "fx:state", log: "fx:log" } as const;

export { FX_ALERT_TFS, FX_MAX_WATCHES };
/** Big-trend filter timeframes that can be built from 1h candles */
const FX_FILTER_TFS = ["2h", "4h", "1d", "1w"];

/** Candles the followed window starts with, and may grow by before it starts over (see lib/alerts/evaluate) */
const FX_EVAL_BARS = 1000;
const FX_GROW_BARS = 1000;
/** A round stops starting new evaluations after this long — it runs after the crypto round in the same call */
const BUDGET_MS = 10_000;
/** The last candle of the week closes with the market: evaluations are still allowed this long after */
const AFTER_CLOSE_MS = 10 * 60_000;
const FAILS_TO_REPORT = 3;

/** A forex watch is an alert watch whose symbol is a pair id ("EURUSD"); it can hold both sides */
export type FxWatch = AlertWatch;
export type FxWatchState = WatchState & {
  /** Data requests (credits) the last evaluation needed */
  credits?: number;
};

export interface FxView {
  watches: (FxWatch & { state: FxWatchState | null })[];
  log: AlertLog[];
  /** Last call of the scheduler (shared with the crypto alerts) */
  tick: AlertsView["tick"];
  /** Where notifications go — managed on /alerts */
  channels: { push: number; telegram: number };
  /** Credits of the data key spent today, as counted by this server (lib/forex/usage) */
  usage: FxDayUsage;
  marketOpen: boolean;
  /** When the market opens again (ms) — now while it is open */
  opensAt: number;
  now: number;
}

interface FxEvent {
  from: Side | null;
  to: Side | null;
  price: number;
  stops: LiveStops | null;
  ev: LiveEval;
  closed: { side: Side; entryPrice: number; entryTime: number; pct: number } | null;
  stats: WatchStats;
}

const BLANK: FxWatchState = {
  primed: false, target: null, since: null, anchor: null, lastBar: 0, lastClose: null, nextBarAt: 0,
  checkedAt: null, changedAt: null, fails: 0, error: null, retryAt: 0, entry: null, stats: NO_STATS,
};

/** Why a strategy cannot be followed on forex (null = OK) */
export function fxWatchBlocker(w: Pick<FxWatch, "preset">): string | null {
  const p = w.preset;
  if (!fxPair(p.symbol)) return "ไม่รู้จักคู่เงินนี้";
  if (!FX_ALERT_TFS.includes(p.interval as FxTf)) return `timeframe ที่เฝ้าได้: ${FX_ALERT_TFS.join(", ")}`;
  if (!fxUsable(p.indicatorId)) return "indicator นี้ต้องใช้ volume ซึ่งตลาด forex ไม่มี";
  const htf = normalizeHtf(p.config.htf);
  if (htf.enabled && !FX_FILTER_TFS.includes(htf.interval)) return "ตัวกรองเทรนด์ใหญ่ของ forex ใช้ได้ที่ 2h, 4h, 1d, 1w";
  if (htf.enabled && !fxUsable(htf.indicator)) return "ตัวกรองเทรนด์ใหญ่นี้ต้องใช้ volume ซึ่งตลาด forex ไม่มี";
  return presetBlocker(p, "futures");
}

// ─── One evaluation ──────────────────────────────────────────
async function evaluateFxWatch(w: FxWatch, prevState: FxWatchState | null): Promise<{ state: FxWatchState; event: FxEvent | null; pending: boolean }> {
  const prev = prevState ?? { ...BLANK };
  const p = w.preset;
  const pair = fxPair(p.symbol);
  const def = getIndicator(p.indicatorId);
  if (!pair) throw new Error("ไม่รู้จักคู่เงินนี้");
  if (!def) throw new Error(`ไม่พบ indicator "${p.indicatorName}" ในระบบแล้ว`);
  const tf = p.interval as FxTf;
  const base = FX_BASE[tf];
  const tfMs = FX_TF_MINUTES[tf] * 60_000;
  const params = normalizeParams(def, p.params);
  /** Candles before the evaluated window (indicator warm-up + margin) */
  const before = Math.max(0, barsNeeded(def, params, p.interval).total - LIVE_EVAL_BARS);

  let anchor = prev.primed ? prev.anchor : null;
  let primed = prev.primed;
  // Candles since the anchor: five trading days in seven
  let wanted = anchor !== null ? Math.ceil(((Date.now() - anchor) / tfMs) * (5 / 7)) + 8 : FX_EVAL_BARS;
  if (anchor !== null && wanted > FX_EVAL_BARS + FX_GROW_BARS) {
    // Start a new window. While nothing is held the position found is adopted silently; while something is
    // held it is still compared, so a close is never missed.
    anchor = null;
    wanted = FX_EVAL_BARS;
    if (!prev.target) primed = false;
  }

  const htfCfg = normalizeHtf(p.config.htf);
  const htfOn = htfApplies(htfCfg, tfMs / 60_000);
  const filter = htfOn ? htfIndicator(htfCfg).filter : null;
  /** 1h candles the filter needs: its warm-up plus the span of the evaluated candles */
  let filterHours = 0;
  if (filter) {
    if (!FX_FILTER_TFS.includes(filter.interval)) throw new Error("ตัวกรองเทรนด์ใหญ่ของ forex ใช้ได้ที่ 2h, 4h, 1d, 1w");
    const htfMs = HTF_MINUTES[filter.interval] * 60_000;
    const htfBars = htfWarmupBars(htfCfg) + Math.ceil(((before + wanted) * tfMs) / htfMs) + 3;
    filterHours = htfBars * (filter.interval === "1w" ? 120 : htfMs / 3_600_000);
  }

  // A larger timeframe costs `factor` 1h candles per candle; the requests are capped, so its window is shorter
  const baseBars = (before + wanted + 2) * base.factor;
  const main = await fxLatest(pair, base.tf, base.tf === "1h" ? Math.max(baseBars, filterHours) : baseBars, base.factor === 1 && !filterHours ? 2 : 4);
  let credits = main.pages;
  const all = fxKlines(main.rows, tf);
  const { closed, forming } = splitClosed(all);
  if (closed.length < 80) throw new Error(`แท่งเทียนไม่พอ (${closed.length})`);
  const last = closed[closed.length - 1];
  const nextBarAt = forming ? forming.closeTime + 1 : fxBarEnd(last.closeTime + 1, tf);
  if (prev.primed && last.openTime <= prev.lastBar) return { state: { ...prev, nextBarAt }, event: null, pending: true };

  if (anchor === null) anchor = closed[Math.max(0, closed.length - FX_EVAL_BARS)].openTime;
  let first = closed.length - 1;
  while (first > 0 && closed[first - 1].openTime >= anchor) first--;

  let htf: KlineData[] | null = null;
  if (filter) {
    let hours: FxRow[] = main.rows;
    if (base.tf !== "1h") {
      const extra = await fxLatest(pair, "1h", filterHours, 2);
      credits += extra.pages;
      hours = extra.rows;
    }
    htf = aggregateRows(hours, filter.interval as FxTf, { stretch: true });
  }

  const price = forming ? +forming.open : +last.close;
  const ev = evaluateLive({ preset: p, market: "futures", closed, nowPrice: price, htfKlines: htf, evalBars: closed.length - first });
  const target = ev.target;
  const changed = primed && target !== prev.target;

  let stops: LiveStops | null = null;
  if (changed && target && usesLiveStops(p.config, def, params)) stops = stopsFor(p.config, target, ev.heldSince?.price ?? price, ev.atr);

  const now = Date.now();
  // Result counted from alert to alert: the price of the entry alert → the price of this one
  let entry = primed ? prev.entry ?? null : null;
  let stats = prev.stats ?? NO_STATS;
  let closedTrade: FxEvent["closed"] = null;
  if (changed) {
    if (prev.target && entry) {
      const pct = pnlPct(prev.target, entry.price, price);
      if (Number.isFinite(pct)) {
        closedTrade = { side: prev.target, entryPrice: entry.price, entryTime: entry.time, pct };
        stats = { trades: stats.trades + 1, wins: stats.wins + (pct > 0 ? 1 : 0), pct: stats.pct + pct };
      }
    }
    entry = target ? { price, time: now } : null;
  }
  return {
    state: {
      primed: true, target, since: target ? ev.heldSince : null, anchor, lastBar: last.openTime, lastClose: +last.close, nextBarAt,
      checkedAt: now, changedAt: changed ? now : prev.changedAt, fails: 0, error: null, retryAt: 0, entry, stats, credits,
    },
    event: changed ? { from: prev.target, to: target, price, stops, ev, closed: closedTrade, stats } : null,
    pending: false,
  };
}

// ─── Notification text ───────────────────────────────────────
const nameOf = (w: FxWatch) => getIndicator(w.preset.indicatorId)?.name ?? w.preset.indicatorName;
const mark = (v: number) => (v > 0 ? "🟢▲" : v < 0 ? "🔴▼" : "⚪");
const pipsOf = (side: Side, entry: number, exit: number, pair: FxPair) => (side === "long" ? exit - entry : entry - exit) / pair.pip;

function fxMessage(w: FxWatch, e: FxEvent, pair: FxPair): AlertMessage {
  const lines = [
    `${nameOf(w)} · Forex`,
    `ราคาตอนนี้ ${fmtFx(e.price, pair)} · ${SIDE_TEXT(e.from)} → ${SIDE_TEXT(e.to)}`,
  ];
  const s = e.stats;
  if (e.closed) {
    const pips = pipsOf(e.closed.side, e.closed.entryPrice, e.price, pair);
    lines.push(`${mark(pips)} ไม้นี้ ${fmtPips(pips)} pip (${fmtSigned(e.closed.pct)}) · ${mark(s.pct)} รวม ${fmtSigned(s.pct)} (${s.trades} ไม้)`);
  } else if (s.trades > 0) {
    lines.push(`${mark(s.pct)} รวม ${fmtSigned(s.pct)} (${s.trades} ไม้ ชนะ ${s.wins})`);
  }
  if (e.to && e.stops) {
    const parts = [e.stops.sl !== null ? `SL ${fmtFx(e.stops.sl, pair)}` : "", e.stops.tp !== null ? `TP ${fmtFx(e.stops.tp, pair)}` : ""].filter(Boolean);
    if (parts.length) lines.push(parts.join(" · "));
  }
  const reason = e.ev.reason?.trim();
  if (reason) lines.push(reason.length > 160 ? `${reason.slice(0, 157)}…` : reason);
  return {
    title: `${pair.symbol} ${w.preset.interval} · ${moveText(e.from, e.to)}`,
    body: lines.join("\n"),
    tag: `fx-${w.id}-${e.ev.lastClosedTime}`,
    path: "/forex/alerts",
  };
}

function fxSignal(w: FxWatch, e: FxEvent, pair: FxPair): LogSignal {
  return {
    symbol: pair.symbol, interval: w.preset.interval, name: nameOf(w), market: "futures",
    from: e.from, to: e.to, price: e.price,
    sl: e.to ? e.stops?.sl ?? null : null,
    tp: e.to ? e.stops?.tp ?? null : null,
    htf: e.ev.htfLabel && e.ev.htfState !== null ? { label: e.ev.htfLabel, state: e.ev.htfState } : null,
    ...(e.closed ? { closedPct: e.closed.pct } : {}),
    total: e.stats,
  };
}

// ─── One round ───────────────────────────────────────────────
export interface FxTickResult {
  /** Why the round did nothing: market closed, or not a minute a forex candle can close on */
  skipped: "closed" | "minute" | null;
  watches: number;
  due: number;
  checked: number;
  events: number;
  busy: boolean;
  /** The data key ran out of credits — the rest waits for the next round */
  limited: boolean;
  ms: number;
}

const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function isDue(s: FxWatchState | undefined, now: number): boolean {
  if (!s) return true;
  if (s.retryAt > now) return false;
  return !s.primed || now >= s.nextBarAt;
}

/**
 * Evaluate every forex watch whose candle has closed. Called after the crypto round by /api/alerts/cron
 * (every minute). The smallest forex timeframe is 5 minutes, so only the first two minutes of each five do
 * anything (the second one picks up what the first could not finish); the other rounds, and all rounds
 * while the market is closed, return without touching the storage.
 * `only`: this watch alone (right after it was added). `force`: evaluate even when no candle has closed.
 */
export async function runFxTick(origin: string, opts: { only?: string; force?: boolean } = {}): Promise<FxTickResult> {
  const started = Date.now();
  const out: FxTickResult = { skipped: null, watches: 0, due: 0, checked: 0, events: 0, busy: false, limited: false, ms: 0 };
  const done = () => {
    out.ms = Date.now() - started;
    return out;
  };
  if (!opts.only && !opts.force) {
    if (!isFxOpen(started - AFTER_CLOSE_MS) && !isFxOpen(started)) out.skipped = "closed";
    else if (new Date(started).getUTCMinutes() % 5 > 1) out.skipped = "minute";
    if (out.skipped) return done();
  }

  const [w, s] = await kvGet([FXK.watches, FXK.state]);
  const watches = asWatches(w);
  const pick = (states: Record<string, FxWatchState>) =>
    watches.filter((x) => !x.paused && (!opts.only || x.id === opts.only) && (opts.force || isDue(states[x.id], Date.now())));
  out.watches = watches.length;
  out.due = pick(asStates(s)).length;
  if (!out.due) return done();
  if (!(await kvLock(55))) {
    out.busy = true;
    return done();
  }

  try {
    const states = asStates((await kvGet([FXK.state]))[0]) as Record<string, FxWatchState>;
    const events: { watch: FxWatch; msg: AlertMessage; kind: AlertLog["kind"]; signal?: LogSignal }[] = [];
    for (const watch of pick(states)) {
      if (Date.now() - started > BUDGET_MS) break;
      const prev = states[watch.id] ?? null;
      try {
        const blocker = fxWatchBlocker(watch);
        if (blocker) throw new Error(blocker);
        const r = await evaluateFxWatch(watch, prev);
        states[watch.id] = r.state;
        out.checked++;
        const pair = fxPair(watch.preset.symbol)!;
        if (r.event) events.push({ watch, msg: fxMessage(watch, r.event, pair), kind: "signal", signal: fxSignal(watch, r.event, pair) });
      } catch (err) {
        if (err instanceof FxDataError && err.limit) {
          // Out of credits is not a fault of the watch: stop here, the next round continues
          out.limited = true;
          if (err.limit === "day") states[watch.id] = { ...(prev ?? { ...BLANK }), error: err.message, checkedAt: Date.now(), retryAt: Date.now() + 30 * 60_000 };
          break;
        }
        const text = err instanceof Error ? err.message : String(err);
        const fails = (prev?.fails ?? 0) + 1;
        states[watch.id] = { ...(prev ?? { ...BLANK }), fails, error: text, checkedAt: Date.now(), retryAt: Date.now() + Math.min(30, fails * 5) * 60_000 - 5_000 };
        if (fails === FAILS_TO_REPORT) {
          const pair = fxPair(watch.preset.symbol);
          events.push({
            watch, kind: "error",
            msg: { title: `${pair?.symbol ?? watch.preset.symbol} ${watch.preset.interval} · เฝ้าสัญญาณไม่ได้`, body: `${nameOf(watch)}\nตรวจไม่สำเร็จหลายรอบติดกัน: ${text}\nระบบจะลองใหม่เป็นระยะ`, tag: `fx-${watch.id}-error`, path: "/forex/alerts" },
          });
        }
      }
    }

    // A removed watch is forgotten. A paused one starts fresh when it comes back but keeps its running result.
    for (const id of Object.keys(states)) {
      const x = watches.find((v) => v.id === id);
      if (!x) delete states[id];
      else if (x.paused) states[id] = { ...BLANK, stats: states[id].stats ?? NO_STATS };
    }
    await kvSet(FXK.state, states);

    if (events.length) {
      const logs: AlertLog[] = [];
      for (const e of events) {
        const sent = await deliver(e.msg, origin);
        logs.push({ id: uid(), time: Date.now(), kind: e.kind, title: e.msg.title, body: e.msg.body, watchId: e.watch.id, ...(e.signal ? { signal: e.signal } : {}), sent });
      }
      const cur = asLog((await kvGet([FXK.log]))[0]);
      await kvSet(FXK.log, [...logs.reverse(), ...cur].slice(0, MAX_LOG));
      out.events = events.length;
    }
  } finally {
    await settleFxCredits();
    await kvUnlock();
  }
  return done();
}

// ─── The page ────────────────────────────────────────────────
export async function fxView(): Promise<FxView> {
  const [w, s, l, t, c, u] = await kvGet([FXK.watches, FXK.state, FXK.log, K.tick, K.channels, FX_USAGE_KEY]);
  const states = asStates(s) as Record<string, FxWatchState>;
  const tick = t as AlertsView["tick"];
  const ch = asChannels(c);
  const now = Date.now();
  return {
    watches: asWatches(w).map((x) => ({ ...x, state: states[x.id] ?? null })),
    log: asLog(l),
    tick: tick && typeof tick.at === "number" ? tick : null,
    channels: { push: ch.push.length, telegram: ch.telegram.length },
    usage: asFxUsage(u, now),
    marketOpen: isFxOpen(now),
    opensAt: nextFxOpen(now),
    now,
  };
}
