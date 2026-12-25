/**
 * One evaluation of a watch on the server: load the latest candles straight from Binance and run the same
 * live evaluation as the trading bot (lib/trading/live). Server only.
 *
 * Like the bot, the evaluated window is anchored at its first candle and only grows, so the position the
 * backtest holds never changes because the window slid. Unlike the bot nothing is cached between calls:
 * every evaluation loads the whole window again (one call per candle close).
 */
import { HOLD_LENGTHS, HOLD_MIN_COINS, holdNow, type HoldNow } from "@/lib/btc-hold";
import { BTC_FILTER, HTF_MINUTES, type Side } from "@/lib/engine/types";
import { normalizeHtf } from "@/lib/engine/htf";
import { getIndicator, htfApplies, htfIndicator, htfWarmupBars, normalizeParams } from "@/lib/engine/registry";
import {
  INTERVAL_MS, LIVE_EVAL_BARS, barsNeeded, btcBarsNeeded, evaluateLive, latestCandles, presetBlocker, splitClosed, stopsFor, usesLiveStops,
  type LiveEval, type LiveStops,
} from "@/lib/trading/live";
import { parseKline, type BinanceKlineRaw, type KlineData } from "@/lib/types/kline";
import { pnlPct } from "./history";
import { NO_STATS, type AlertWatch, type WatchState, type WatchStats } from "./types";

/**
 * Candles the anchored window may grow by before it starts over. Smaller than the bot's 5,000: the server
 * loads and computes the whole window at every candle close.
 */
export const ALERT_GROW_BARS = 1500;

const BINANCE = "https://api.binance.com";

async function binancePage(params: Record<string, string>): Promise<KlineData[]> {
  const res = await fetch(`${BINANCE}/api/v3/klines?${new URLSearchParams(params)}`, { cache: "no-store", signal: AbortSignal.timeout(12_000) });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Binance ตอบ HTTP ${res.status}${text ? `: ${text.slice(0, 140)}` : ""}`);
  }
  return ((await res.json()) as BinanceKlineRaw[]).map(parseKline);
}

export const fetchLatestServer = (symbol: string, interval: string, total: number) => latestCandles(binancePage, symbol, interval, total);

let btcDaily: { at: number; rows: Promise<KlineData[]>; asked: number } | null = null;
/** BTC daily candles, shared by the watches checked in one go (never kept past the end of a UTC day) */
async function fetchBtcDaily(total: number): Promise<KlineData[]> {
  const now = Date.now();
  const c = btcDaily;
  if (c && c.asked >= total && now - c.at < 30_000 && Math.floor(now / 86_400_000) === Math.floor(c.at / 86_400_000)) return c.rows;
  // The request itself is shared: the coins of a basket ask for it at the same moment
  const mine = { at: now, rows: fetchLatestServer(BTC_FILTER.symbol, BTC_FILTER.interval, total), asked: total };
  btcDaily = mine;
  mine.rows.catch(() => { if (btcDaily === mine) btcDaily = null; });
  return mine.rows;
}

/** Why a watch cannot be followed (null = OK) */
export function watchBlocker(w: Pick<AlertWatch, "preset" | "market" | "btcHold">): string | null {
  if (w.btcHold) return (HOLD_LENGTHS as readonly number[]).includes(w.btcHold.length) && w.btcHold.coins.length >= HOLD_MIN_COINS ? null : "กฎถือทั้งชุดนี้ไม่ถูกต้อง";
  const p = w.preset;
  if (!/^[A-Z0-9]{5,20}$/.test(p.symbol ?? "")) return "ชื่อคู่เหรียญไม่ถูกต้อง";
  if (!(INTERVAL_MS(p.interval) >= 60_000)) return "Timeframe นี้เล็กเกินไป — server ตรวจได้นาทีละครั้ง";
  return presetBlocker(p, w.market);
}

export interface WatchEvent {
  from: Side | null;
  to: Side | null;
  /** Price a market order would get now */
  price: number;
  stops: LiveStops | null;
  ev: LiveEval;
  /** The position this change closed, measured from its entry alert (null: none, or no entry alert was sent for it) */
  closed: { side: Side; entryPrice: number; entryTime: number; pct: number } | null;
  /** Running result of the strategy, this change included */
  stats: WatchStats;
}

export interface WatchResult {
  state: WatchState;
  /** The target changed — send a notification */
  event: WatchEvent | null;
  /** A `btcHold` watch: BTC crossed its line — send a notification */
  crossed?: HoldNow;
  /** No new closed candle since the last evaluation (`state.nextBarAt` says when to ask again) */
  pending: boolean;
}

const BLANK: WatchState = {
  primed: false, target: null, since: null, anchor: null, lastBar: 0, lastClose: null, nextBarAt: 0,
  checkedAt: null, changedAt: null, fails: 0, error: null, retryAt: 0, entry: null, stats: NO_STATS,
};

export function blankState(): WatchState {
  return { ...BLANK };
}

/** Days looked back past the average, to tell since when BTC is on its side of the line */
const HOLD_LOOKBACK = 400;

/** BTC's last closed day against its average. The side found first is adopted without a notification */
async function evaluateHold(length: number, prev: WatchState): Promise<WatchResult> {
  const rows = await fetchLatestServer(BTC_FILTER.symbol, BTC_FILTER.interval, length + HOLD_LOOKBACK);
  const { closed, forming } = splitClosed(rows);
  const now = holdNow(closed.map((k) => ({ time: k.openTime, close: +k.close })), length);
  if (!now) throw new Error(`แท่งเทียนไม่พอ (${closed.length})`);
  const last = closed[closed.length - 1];
  const nextBarAt = forming ? forming.closeTime + 1 : last.closeTime + 1 + INTERVAL_MS(BTC_FILTER.interval);
  if (prev.primed && last.openTime <= prev.lastBar) return { state: { ...prev, nextBarAt, fails: 0, error: null, retryAt: 0 }, event: null, pending: true };
  const target: Side | null = now.above ? "long" : null;
  const crossed = prev.primed && target !== prev.target;
  const at = Date.now();
  return {
    state: {
      ...prev, primed: true, target, since: now.since ? { time: now.since.time, price: now.since.close } : null, lastBar: last.openTime, lastClose: now.close, nextBarAt,
      checkedAt: at, changedAt: crossed ? at : prev.changedAt, fails: 0, error: null, retryAt: 0,
    },
    event: null, pending: false, ...(crossed ? { crossed: now } : {}),
  };
}

export async function evaluateWatch(w: AlertWatch, prevState: WatchState | null): Promise<WatchResult> {
  const prev = prevState ?? blankState();
  if (w.btcHold) return evaluateHold(w.btcHold.length, prev);
  const p = w.preset;
  const def = getIndicator(p.indicatorId);
  if (!def) throw new Error(`ไม่พบ indicator "${p.indicatorName}" ในระบบแล้ว`);
  const params = normalizeParams(def, p.params);
  const need = barsNeeded(def, params, p.interval);
  const tfMs = INTERVAL_MS(p.interval);
  /** Candles before the evaluated window (indicator warm-up) */
  const before = Math.max(0, need.total - LIVE_EVAL_BARS);

  let anchor = prev.primed ? prev.anchor : null;
  let primed = prev.primed;
  let wanted = anchor !== null ? Math.ceil((Date.now() - anchor) / tfMs) + 1 : LIVE_EVAL_BARS;
  if (anchor !== null && wanted > LIVE_EVAL_BARS + ALERT_GROW_BARS) {
    // Start a new window. While nothing is held the position found is adopted silently (as the bot does);
    // while something is held it is still compared, so a close is never missed.
    anchor = null;
    wanted = LIVE_EVAL_BARS;
    if (!prev.target) primed = false;
  }

  const rows = await fetchLatestServer(p.symbol, p.interval, before + wanted + 1);
  const { closed, forming } = splitClosed(rows);
  if (closed.length < 50) throw new Error(`แท่งเทียนไม่พอ (${closed.length})`);
  const last = closed[closed.length - 1];
  const nextBarAt = forming ? forming.closeTime + 1 : last.closeTime + 1 + tfMs;
  if (prev.primed && last.openTime <= prev.lastBar) return { state: { ...prev, nextBarAt }, event: null, pending: true };

  if (anchor === null) anchor = closed[Math.max(0, closed.length - LIVE_EVAL_BARS)].openTime;
  let first = closed.length - 1;
  while (first > 0 && closed[first - 1].openTime >= anchor) first--;

  let htf: KlineData[] | null = null;
  const htfCfg = normalizeHtf(p.config.htf);
  if (htfApplies(htfCfg, tfMs / 60_000)) {
    const { filter } = htfIndicator(htfCfg);
    const htfMs = HTF_MINUTES[filter.interval] * 60_000;
    const want = Math.min(1500, htfWarmupBars(htfCfg) + Math.ceil((closed.length * tfMs) / htfMs) + 3);
    htf = await fetchLatestServer(p.symbol, filter.interval, want);
  }

  const btc = p.config.btcFilter ? await fetchBtcDaily(btcBarsNeeded(closed.length, tfMs)) : null;

  const price = forming ? +forming.open : +last.close;
  const ev = evaluateLive({ preset: p, market: w.market, closed, nowPrice: price, htfKlines: htf, btcKlines: btc, evalBars: closed.length - first });
  const target: Side | null = w.market === "spot" && ev.target === "short" ? null : ev.target;
  const changed = primed && target !== prev.target;

  let stops: LiveStops | null = null;
  if (changed && target && usesLiveStops(p.config, def, params)) stops = stopsFor(p.config, target, ev.heldSince?.price ?? price, ev.atr);

  const now = Date.now();
  // Result counted from alert to alert: the price of the entry alert → the price of this one
  let entry = primed ? prev.entry ?? null : null;
  let stats = prev.stats ?? NO_STATS;
  let closedTrade: WatchEvent["closed"] = null;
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
      checkedAt: now, changedAt: changed ? now : prev.changedAt, fails: 0, error: null, retryAt: 0, entry, stats,
    },
    event: changed ? { from: prev.target, to: target, price, stops, ev, closed: closedTrade, stats } : null,
    pending: false,
  };
}
