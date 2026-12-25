"use client";

/**
 * Trading bot that runs in this browser tab.
 *
 * Every candle close it runs the strategy preset (same engine as /klines) on the latest closed candles and
 * reads the position the backtest holds now ("target"). It trades only when the target *changes*:
 *   flat → long   : open Long        long → flat  : close
 *   flat → short  : open Short (Futures only)    long → short: close, then open Short …
 * On start it waits for the next change (it never buys in the middle of a move).
 * Between candle closes it checks the price against stop-loss / take-profit / trailing (signal strategies).
 *
 * One strategy can trade several coins. Each coin has its own lane (candles, state, position, errors): a coin
 * that fails is set aside while the others go on. Signals are worked out side by side, orders go out one at a time.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getIndicator, htfApplies, htfIndicator, htfWarmupBars, normalizeParams } from "@/lib/engine/registry";
import { normalizeHtf } from "@/lib/engine/htf";
import { BTC_FILTER, HTF_MINUTES, type Side } from "@/lib/engine/types";
import type { KlineData } from "@/lib/types/kline";
import type { BotPreset } from "@/lib/trading/presets";
import {
  INTERVAL_MS, LIVE_EVAL_BARS, LIVE_GROW_BARS, barsNeeded, btcBarsNeeded, evaluateLive, fetchLatest, floorToStep, mergeCandles, presetBlocker, splitClosed,
  stopHit, stopsFor, trailLevel, usesLiveStops, type LiveEval, type LiveStops, type Market,
} from "@/lib/trading/live";
import { ApiError, api, hintFor, type Creds, type SymbolRules } from "./api";

export interface BotSettings {
  presetId: string | null;
  /** Pairs the strategy trades (empty = only the pair it was sent with) */
  coins: string[];
  market: Market;
  /** USDT per trade of one coin (on Futures: margin; position value = amount × leverage) */
  amountUsdt: number;
  leverage: number;
  /** true = orders are only validated by Binance (/order/test), nothing is bought */
  test: boolean;
  /** How often the price is checked between candle closes (seconds) */
  pollSec: number;
  /** Price chart with the strategy's indicator shown on the bot tab */
  showChart: boolean;
  /** Sound when the bot opens / closes a position or fails (see use-bot-alerts) */
  sound: boolean;
  /** Keep the screen on while the bot runs — a phone that locks stops the bot */
  keepAwake: boolean;
  /** System notification for the same events (needs the notification permission) */
  notify: boolean;
}

/** Candles for the chart: `closed` is exactly what the last evaluation used (new array per candle close) */
export interface BotChart {
  closed: KlineData[];
  /** Candle in progress — refreshed on every price check */
  forming: KlineData | null;
}

export interface BotPosition {
  side: Side;
  /** Base-asset quantity the bot holds */
  qty: string;
  entryPrice: number;
  entryTime: number;
  /** Best price since entry (trailing stop) */
  extreme: number;
  stops: LiveStops | null;
  test: boolean;
  market: Market;
  symbol: string;
  presetId: string;
}

export interface BotTrade {
  id: string;
  side: Side;
  symbol: string;
  market: Market;
  test: boolean;
  qty: string;
  entryPrice: number;
  exitPrice: number;
  entryTime: number;
  exitTime: number;
  /** % before fees (× leverage on Futures = return on margin) */
  pnlPct: number;
  pnlUsdt: number;
  reason: CloseReason;
}

export type LogKind = "info" | "signal" | "open" | "close" | "warn" | "error";
export interface BotLog {
  id: string;
  time: number;
  kind: LogKind;
  text: string;
  detail?: string;
}

export type CloseReason = "signal" | "stopLoss" | "takeProfit" | "trailing" | "manual" | "sync";
export const CLOSE_REASON_LABEL: Record<CloseReason, string> = {
  signal: "กลยุทธ์สั่งปิด",
  stopLoss: "ชน Stop Loss",
  takeProfit: "ชน Take Profit",
  trailing: "ชน Trailing Stop",
  manual: "ปิดด้วยมือ",
  sync: "ปรับให้ตรงกับกลยุทธ์",
};

export type BotPhase = "stopped" | "starting" | "waiting" | "holding";

interface Persisted {
  settings: BotSettings;
  /** At most one per coin */
  positions: BotPosition[];
  /** Before several coins could be traded: the one position */
  position?: BotPosition | null;
  logs: BotLog[];
  trades: BotTrade[];
}

const STORE_KEY = "trading.bot";
const MAX_LOGS = 200;
const MAX_TRADES = 200;
/** Most coins at once: more would be too many requests for a phone and for the free hosting plan */
export const MAX_COINS = 20;
/** Coins loaded side by side */
const PARALLEL = 4;
/** Coins held on Futures that have no stops: their price is only shown, so it is read this often (ms) */
const IDLE_PRICE_MS = 60_000;

export const DEFAULT_SETTINGS: BotSettings = {
  presetId: null,
  coins: [],
  market: "spot",
  amountUsdt: 20,
  leverage: 1,
  test: true,
  pollSec: 15,
  showChart: true,
  sound: true,
  keepAwake: true,
  notify: false,
};

const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const sideLabel = (s: Side | null) => (s === "long" ? "Long (ถือขึ้น)" : s === "short" ? "Short (ถือลง)" : "ว่าง (ไม่ถือ)");

function readStore(): Persisted | null {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as Persisted) : null;
  } catch {
    return null;
  }
}

function errText(err: unknown): { text: string; detail?: string } {
  if (err instanceof ApiError) {
    const hint = hintFor(err.code);
    return { text: hint || err.message, detail: hint ? `${err.message}${err.code !== undefined ? ` (code ${err.code})` : ""}` : err.code !== undefined ? `code ${err.code}` : undefined };
  }
  return { text: err instanceof Error ? err.message : String(err) };
}

/** What one coin needs between checks */
interface Lane {
  symbol: string;
  candles: KlineData[];
  /** Timeframe the cached candles belong to, and the cached filter timeframe */
  interval: string;
  htf: KlineData[];
  htfKey: string;
  /** Open time of the first evaluated candle — fixed while the bot runs so the backtest state never shifts */
  anchor: number | null;
  lastEvalBar: number;
  nextBar: number;
  prevTarget: Side | null;
  firstEval: boolean;
  retryClose: { reason: CloseReason; tries: number } | null;
  /** Failed evaluations in a row */
  errors: number;
  /** Set aside after too many failures — the other coins go on */
  paused: boolean;
  priceAt: number;
}

const newLane = (symbol: string): Lane => ({
  symbol, candles: [], interval: "", htf: [], htfKey: "", anchor: null, lastEvalBar: 0, nextBar: 0,
  prevTarget: null, firstEval: true, retryClose: null, errors: 0, paused: false, priceAt: 0,
});

/** What the page shows of one coin */
export interface CoinView {
  evalInfo: LiveEval | null;
  chart: BotChart | null;
  price: number | null;
  error: string | null;
  paused: boolean;
}
const NO_VIEW: CoinView = { evalInfo: null, chart: null, price: null, error: null, paused: false };

export const coinOf = (pair: string) => pair.replace(/USDT$/, "");

/** Pairs a preset is traded on with these settings */
export function coinsOf(settings: BotSettings, preset: BotPreset | null): string[] {
  if (settings.coins.length) return settings.coins.slice(0, MAX_COINS);
  return preset ? [preset.symbol] : [];
}

/** Settings that select a preset: it brings its own coins */
export const pickPreset = (p: BotPreset): Pick<BotSettings, "presetId" | "coins"> => ({ presetId: p.id, coins: (p.coins ?? []).slice(0, MAX_COINS) });

export function unrealizedOf(pos: BotPosition, price: number | null, leverage: number) {
  if (price === null) return null;
  const sign = pos.side === "long" ? 1 : -1;
  const lev = pos.market === "futures" ? leverage : 1;
  return {
    pct: (sign * (price - pos.entryPrice) / pos.entryPrice) * 100 * lev,
    usdt: sign * (price - pos.entryPrice) * parseFloat(pos.qty),
    trail: pos.stops ? trailLevel(pos.stops, pos.side, pos.extreme) : null,
  };
}

/** Run `work` over the list a few at a time; failures come back as { error } */
async function inBatches<T, R>(list: T[], size: number, work: (x: T) => Promise<R>): Promise<{ item: T; value?: R; error?: unknown }[]> {
  const out: { item: T; value?: R; error?: unknown }[] = [];
  for (let i = 0; i < list.length; i += size) {
    out.push(...await Promise.all(list.slice(i, i + size).map((item) => work(item).then((value) => ({ item, value }), (error: unknown) => ({ item, error })))));
  }
  return out;
}

export function useBot(opts: { creds: Creds | null; presets: BotPreset[] }) {
  const { creds, presets } = opts;

  // ─── Persisted state ─────────────────────────────────────
  const [settings, setSettingsState] = useState<BotSettings>(DEFAULT_SETTINGS);
  const [positions, setPositionsState] = useState<BotPosition[]>([]);
  const [logs, setLogs] = useState<BotLog[]>([]);
  const [trades, setTrades] = useState<BotTrade[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const s = readStore();
    if (s) {
      const next = { ...DEFAULT_SETTINGS, ...s.settings };
      if (!Array.isArray(next.coins)) next.coins = [];
      setSettingsState(next);
      const held = Array.isArray(s.positions) ? s.positions : s.position ? [s.position] : [];
      setPositionsState(held);
      // The loop and the buttons read the ref — without this a position restored after a reload was invisible to them
      positionsRef.current = held;
      setLogs(Array.isArray(s.logs) ? s.logs : []);
      setTrades(Array.isArray(s.trades) ? s.trades : []);
    }
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    try {
      window.localStorage.setItem(STORE_KEY, JSON.stringify({ settings, positions, logs, trades } satisfies Persisted));
    } catch {
      /* ignore */
    }
  }, [loaded, settings, positions, logs, trades]);

  // ─── Runtime state ───────────────────────────────────────
  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState<BotPhase>("stopped");
  const [views, setViews] = useState<Record<string, CoinView>>({});
  /** Coin the user picked to look at */
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [lastCheck, setLastCheck] = useState<number | null>(null);
  const [nextBarAt, setNextBarAt] = useState<number | null>(null);
  /** Problem of the whole bot (a problem of one coin is in its view) */
  const [error, setError] = useState<string | null>(null);

  // Refs read by the loop (never stale)
  const settingsRef = useRef(settings);
  const positionsRef = useRef(positions);
  const credsRef = useRef(creds);
  const presetsRef = useRef(presets);
  useEffect(() => { settingsRef.current = settings; }, [settings]);
  useEffect(() => { credsRef.current = creds; }, [creds]);
  useEffect(() => { presetsRef.current = presets; }, [presets]);

  const runningRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tickingRef = useRef(false);
  const lanesRef = useRef<Map<string, Lane>>(new Map());
  /** BTC daily candles for the BTC filter — the same for every coin */
  const btcRef = useRef<KlineData[]>([]);
  const btcJobRef = useRef<{ minute: number; want: number; job: Promise<KlineData[]> } | null>(null);
  const viewingRef = useRef<string | null>(null);
  const rulesRef = useRef<Map<string, SymbolRules>>(new Map());
  /** Rounds in a row in which nothing could be reached */
  const errorsRef = useRef(0);
  /** Orders go out one at a time, also when the user presses "close" while the loop is trading */
  const orderQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  const positionOf = useCallback((symbol: string) => positionsRef.current.find((p) => p.symbol === symbol) ?? null, []);
  const setPosition = useCallback((symbol: string, p: BotPosition | null) => {
    const list = positionsRef.current;
    positionsRef.current = !p ? list.filter((x) => x.symbol !== symbol)
      : list.some((x) => x.symbol === symbol) ? list.map((x) => (x.symbol === symbol ? p : x)) : [...list, p];
    setPositionsState(positionsRef.current);
  }, []);
  const patchView = useCallback((symbol: string, patch: Partial<CoinView>) => {
    setViews((prev) => ({ ...prev, [symbol]: { ...(prev[symbol] ?? NO_VIEW), ...patch } }));
  }, []);
  const laneOf = useCallback((symbol: string): Lane => {
    let l = lanesRef.current.get(symbol);
    if (!l) { l = newLane(symbol); lanesRef.current.set(symbol, l); }
    return l;
  }, []);
  const inOrder = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    const next = orderQueueRef.current.then(work, work);
    orderQueueRef.current = next.catch(() => undefined);
    return next;
  }, []);

  const log = useCallback((kind: LogKind, text: string, detail?: string) => {
    setLogs((prev) => [{ id: uid(), time: Date.now(), kind, text, detail }, ...prev].slice(0, MAX_LOGS));
  }, []);

  const setSettings = useCallback((patch: Partial<BotSettings>) => {
    setSettingsState((prev) => {
      const next = { ...prev, ...patch };
      settingsRef.current = next;
      return next;
    });
  }, []);

  const preset = useMemo(() => presets.find((p) => p.id === settings.presetId) ?? null, [presets, settings.presetId]);
  const presetRef = useRef(preset);
  useEffect(() => { presetRef.current = preset; }, [preset]);
  const coins = useMemo(() => coinsOf(settings, preset), [settings, preset]);
  const coinsRef = useRef(coins);
  useEffect(() => { coinsRef.current = coins; }, [coins]);
  /** Which coin a line is about — only said when there are several */
  const tag = useCallback((symbol: string) => (coinsRef.current.length > 1 || !coinsRef.current.includes(symbol) ? `${coinOf(symbol)}: ` : ""), []);

  const rulesFor = useCallback(async (market: Market, symbol: string) => {
    const key = `${market}:${symbol}`;
    const cached = rulesRef.current.get(key);
    if (cached) return cached;
    const r = await api.rules(market, symbol);
    rulesRef.current.set(key, r);
    return r;
  }, []);

  // ─── Orders ──────────────────────────────────────────────
  const openPosition = useCallback((symbol: string, side: Side, ev: LiveEval | null): Promise<boolean> => inOrder(async () => {
    const s = settingsRef.current;
    const p = presetRef.current;
    const c = credsRef.current;
    if (!p || !c || positionOf(symbol)) return false;
    const pre = tag(symbol);
    setBusy(`${pre}${side === "long" ? "กำลังส่งคำสั่งเปิด Long…" : "กำลังส่งคำสั่งเปิด Short…"}`);
    try {
      const rules = await rulesFor(s.market, symbol);
      const now = await api.price(s.market, symbol);
      patchView(symbol, { price: now });
      let qty: string;
      let entry = now;
      // Less money while the candles swing, when the preset was tested that way — never below what the exchange accepts
      const part = p.config.sizing === "calm" ? Math.min(1, ev?.sizePart ?? 1) : 1;

      if (s.market === "spot") {
        if (side !== "long") return false;
        if (rules.minNotional && s.amountUsdt < rules.minNotional) {
          throw new Error(`จำนวนเงินต่อไม้ ${s.amountUsdt} USDT ต่ำกว่าขั้นต่ำของคู่นี้ (${rules.minNotional} USDT)`);
        }
        let spend = s.amountUsdt;
        if (part < 1) {
          const scaled = Math.max(s.amountUsdt * part, (rules.minNotional ?? 0) * 1.01);
          spend = Math.min(s.amountUsdt, scaled >= 1 ? Math.ceil(scaled * 100) / 100 : Number(scaled.toFixed(8)));
        }
        const res = await api.spotOrder(c, { symbol, side: "BUY", type: "MARKET", quoteOrderQty: String(spend), testOrder: s.test });
        if (s.test) {
          qty = floorToStep(spend / now, rules.stepSize);
        } else {
          const exec = parseFloat(res.executedQty ?? "0");
          const quote = parseFloat(res.cummulativeQuoteQty ?? "0");
          // Fee charged in the coin itself reduces what we can sell later
          const feeBase = (res.fills ?? []).filter((f) => f.commissionAsset === rules.baseAsset).reduce((a, f) => a + parseFloat(f.commission), 0);
          qty = floorToStep(exec - feeBase, rules.stepSize);
          if (exec > 0 && quote > 0) entry = quote / exec;
        }
      } else {
        const notional = s.amountUsdt * s.leverage;
        qty = floorToStep((notional * part) / now, rules.stepSize);
        if (part < 1) {
          const step = parseFloat(rules.stepSize);
          const least = floorToStep(Math.max(parseFloat(rules.minQty), (rules.minNotional ?? 0) / now) + step * 0.999, rules.stepSize);
          if (parseFloat(qty) < parseFloat(least) && parseFloat(least) * now <= notional) qty = least;
        }
        if (!(parseFloat(qty) > 0) || parseFloat(qty) < parseFloat(rules.minQty)) {
          throw new Error(`จำนวนสัญญาต่ำกว่าขั้นต่ำ (${rules.minQty} ${rules.baseAsset}) — เพิ่มเงินต่อไม้หรือ Leverage`);
        }
        if (rules.minNotional && parseFloat(qty) * now < rules.minNotional) {
          throw new Error(`มูลค่าสถานะ ${(parseFloat(qty) * now).toFixed(2)} USDT ต่ำกว่าขั้นต่ำ Futures (${rules.minNotional} USDT) — เพิ่มเงินต่อไม้หรือ Leverage`);
        }
        const res = await api.futuresOrder(c, { symbol, side: side === "long" ? "BUY" : "SELL", quantity: qty, test: s.test });
        if (!s.test) {
          if (parseFloat(res.avgPrice ?? "0") > 0) entry = parseFloat(res.avgPrice!);
          if (parseFloat(res.executedQty ?? "0") > 0) qty = res.executedQty!;
        }
      }

      const def = getIndicator(p.indicatorId);
      const params = def ? normalizeParams(def, p.params) : {};
      const stops = usesLiveStops(p.config, def, params) ? stopsFor(p.config, side, entry, ev?.atr ?? null) : null;
      setPosition(symbol, {
        side, qty, entryPrice: entry, entryTime: Date.now(), extreme: entry, stops,
        test: s.test, market: s.market, symbol, presetId: p.id,
      });
      const value = parseFloat(qty) * entry;
      log("open",
        `${s.test ? "[ทดสอบ] " : ""}${pre}เปิด ${side === "long" ? "Long" : "Short"} ${qty} ${rules.baseAsset} @ ${entry.toLocaleString(undefined, { maximumFractionDigits: 8 })}`,
        `${s.market === "futures" ? `Futures ${s.leverage}x · มูลค่า ≈ ${value.toFixed(2)} USDT · margin ≈ ${(value / s.leverage).toFixed(2)} USDT` : `Spot · ใช้ ≈ ${value.toFixed(2)} USDT`}${stops ? ` · SL ${stops.sl?.toFixed(4) ?? "—"} · TP ${stops.tp?.toFixed(4) ?? "—"}` : ""}${part < 1 ? ` · ลงเงินราว ${Math.round(part * 100)}% ของที่ตั้งไว้ เพราะราคาแกว่งแรง` : ""}`);
      return true;
    } catch (err) {
      const e = errText(err);
      log("error", `${pre}เปิด ${side === "long" ? "Long" : "Short"} ไม่สำเร็จ: ${e.text}`, e.detail);
      return false;
    } finally {
      setBusy(null);
    }
  }), [rulesFor, setPosition, patchView, positionOf, inOrder, tag, log]);

  const closePosition = useCallback((symbol: string, reason: CloseReason): Promise<boolean> => inOrder(async () => {
    const pos = positionOf(symbol);
    const c = credsRef.current;
    if (!pos) return true;
    const pre = tag(symbol);
    const lane = laneOf(symbol);
    if (!c) { log("error", `${pre}ยังไม่ได้เชื่อมต่อ API — ปิดสถานะไม่ได้`); return false; }
    setBusy(`${pre}กำลังส่งคำสั่งปิดสถานะ…`);
    try {
      const rules = await rulesFor(pos.market, pos.symbol);
      const now = await api.price(pos.market, pos.symbol);
      patchView(symbol, { price: now });
      let exit = now;
      let qty = pos.qty;

      if (pos.market === "spot") {
        if (!pos.test) {
          const acc = await api.spotAccount(c);
          const free = parseFloat(acc.balances.find((b) => b.asset === rules.baseAsset)?.free ?? "0");
          qty = floorToStep(Math.min(parseFloat(pos.qty), free), rules.stepSize);
        }
        const q = parseFloat(qty);
        if (!(q > 0) || q < parseFloat(rules.minQty) || (rules.minNotional && q * now < rules.minNotional)) {
          log("warn", `${pre}ยอด ${rules.baseAsset} ที่เหลือ (${qty}) ต่ำกว่าขั้นต่ำที่ขายได้ — ล้างสถานะของบอทโดยไม่ส่งคำสั่ง`);
          setPosition(symbol, null);
          lane.retryClose = null;
          return true;
        }
        const res = await api.spotOrder(c, { symbol: pos.symbol, side: "SELL", type: "MARKET", quantity: qty, testOrder: pos.test });
        const exec = parseFloat(res.executedQty ?? "0");
        const quote = parseFloat(res.cummulativeQuoteQty ?? "0");
        if (!pos.test && exec > 0 && quote > 0) exit = quote / exec;
      } else {
        if (!pos.test) {
          const fp = await api.futuresPosition(c, pos.symbol);
          const want = pos.side === "long" ? 1 : -1;
          if (fp.positionAmt === 0 || Math.sign(fp.positionAmt) !== want) {
            log("warn", `${pre}ไม่พบสถานะนี้บน Binance แล้ว (อาจถูกปิดด้วยมือหรือถูก Liquidate) — ล้างสถานะของบอท`);
            setPosition(symbol, null);
            lane.retryClose = null;
            return true;
          }
          qty = floorToStep(Math.abs(fp.positionAmt), rules.stepSize);
        }
        const res = await api.futuresOrder(c, {
          symbol: pos.symbol, side: pos.side === "long" ? "SELL" : "BUY", quantity: qty, reduceOnly: true, test: pos.test,
        });
        if (!pos.test && parseFloat(res.avgPrice ?? "0") > 0) exit = parseFloat(res.avgPrice!);
      }

      const sign = pos.side === "long" ? 1 : -1;
      const lev = pos.market === "futures" ? settingsRef.current.leverage : 1;
      const pnlPct = (sign * (exit - pos.entryPrice) / pos.entryPrice) * 100 * lev;
      const pnlUsdt = sign * (exit - pos.entryPrice) * parseFloat(qty);
      setTrades((prev) => [{
        id: uid(), side: pos.side, symbol: pos.symbol, market: pos.market, test: pos.test, qty,
        entryPrice: pos.entryPrice, exitPrice: exit, entryTime: pos.entryTime, exitTime: Date.now(), pnlPct, pnlUsdt, reason,
      }, ...prev].slice(0, MAX_TRADES));
      setPosition(symbol, null);
      lane.retryClose = null;
      log("close",
        `${pos.test ? "[ทดสอบ] " : ""}${pre}ปิด ${pos.side === "long" ? "Long" : "Short"} ${qty} @ ${exit.toLocaleString(undefined, { maximumFractionDigits: 8 })} · ${pnlUsdt >= 0 ? "+" : ""}${pnlUsdt.toFixed(2)} USDT (${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(2)}%)`,
        `${CLOSE_REASON_LABEL[reason]} · ก่อนหักค่าธรรมเนียม`);
      return true;
    } catch (err) {
      const e = errText(err);
      log("error", `${pre}ปิดสถานะไม่สำเร็จ: ${e.text}`, e.detail);
      return false;
    } finally {
      setBusy(null);
    }
  }), [rulesFor, setPosition, patchView, positionOf, laneOf, inOrder, tag, log]);

  /** Close; on failure keep retrying on the next ticks (a stuck position is the worst case) */
  const closeWithRetry = useCallback(async (symbol: string, reason: CloseReason) => {
    const ok = await closePosition(symbol, reason);
    const lane = laneOf(symbol);
    if (!ok) lane.retryClose = { reason, tries: (lane.retryClose?.tries ?? 0) + 1 };
    return ok;
  }, [closePosition, laneOf]);

  // ─── Loop ────────────────────────────────────────────────
  const checkStops = useCallback(async (symbol: string, now: number) => {
    const pos = positionOf(symbol);
    if (!pos?.stops) return;
    const better = pos.side === "long" ? now > pos.extreme : now < pos.extreme;
    if (better) setPosition(symbol, { ...pos, extreme: now });
    const extreme = better ? now : pos.extreme;
    const hit = stopHit(pos.stops, pos.side, extreme, now);
    if (hit) {
      log("signal", `${tag(symbol)}ราคา ${now} ${CLOSE_REASON_LABEL[hit]}`);
      await closeWithRetry(symbol, hit);
    }
  }, [positionOf, setPosition, tag, log, closeWithRetry]);

  /** BTC daily candles: coins evaluated in the same minute share one request */
  const loadBtc = useCallback((want: number): Promise<KlineData[]> => {
    const minute = Math.floor(Date.now() / 60_000);
    const had = btcJobRef.current;
    if (had && had.minute === minute && had.want >= want) return had.job;
    const job = (async () => {
      const cur = btcRef.current;
      const fresh = cur.length ? await fetchLatest(BTC_FILTER.symbol, BTC_FILTER.interval, 3) : [];
      const whole = cur.length < want || (fresh.length > 0 && fresh[0].openTime > cur[cur.length - 1].openTime + 86_400_000);
      btcRef.current = whole ? await fetchLatest(BTC_FILTER.symbol, BTC_FILTER.interval, want + 30) : mergeCandles(cur, fresh, Infinity);
      return btcRef.current;
    })();
    btcJobRef.current = { minute, want, job };
    job.catch(() => { if (btcJobRef.current?.job === job) btcJobRef.current = null; });
    return job;
  }, []);

  const evaluateLane = useCallback(async (lane: Lane, trade: boolean): Promise<LiveEval | null> => {
    const p = presetRef.current;
    const s = settingsRef.current;
    if (!p) throw new Error("ยังไม่ได้เลือกกลยุทธ์");
    const def = getIndicator(p.indicatorId);
    if (!def) throw new Error(`ไม่พบ indicator ${p.indicatorName}`);
    const params = normalizeParams(def, p.params);
    const need = barsNeeded(def, params, p.interval);
    const tfMs = INTERVAL_MS(p.interval);
    const { symbol } = lane;

    // Candles: the whole history once, then only what is new (refetching any hole left by sleep / offline)
    if (lane.interval !== p.interval) {
      lane.interval = p.interval;
      lane.candles = [];
      lane.htf = [];
      lane.anchor = null;
    }
    const cached = lane.candles;
    if (!cached.length) {
      lane.candles = await fetchLatest(symbol, p.interval, need.total + 1);
    } else {
      const lastTime = cached[cached.length - 1].openTime;
      let fresh = await fetchLatest(symbol, p.interval, 5);
      if (fresh.length && fresh[0].openTime > lastTime + tfMs) {
        const missing = Math.ceil((fresh[fresh.length - 1].openTime - lastTime) / tfMs) + 2;
        if (missing > need.total) {
          // Away for longer than the whole window — start over
          lane.candles = [];
          lane.anchor = null;
          lane.firstEval = true;
          fresh = await fetchLatest(symbol, p.interval, need.total + 1);
        } else {
          fresh = await fetchLatest(symbol, p.interval, missing);
        }
      }
      lane.candles = mergeCandles(lane.candles, fresh, Infinity);
    }

    let { closed, forming } = splitClosed(lane.candles);
    // The anchored window grows by one candle per close; restart it once it is far longer than needed,
    // but only while nothing is held (a restart can change the simulated state)
    if (trade && lane.anchor !== null && closed.length > need.total + LIVE_GROW_BARS && !positionOf(symbol)) {
      lane.candles = lane.candles.slice(-(need.total + 1));
      lane.anchor = null;
      lane.firstEval = true;
      log("info", `${tag(symbol)}ข้อมูลสะสมเกิน ${(need.total + LIVE_GROW_BARS).toLocaleString()} แท่ง — เริ่มช่วงประเมินใหม่ (ไม่กระทบสถานะ เพราะบอทไม่ได้ถืออะไรอยู่)`);
      ({ closed, forming } = splitClosed(lane.candles));
    }
    if (closed.length < 50) throw new Error(`แท่งเทียนไม่พอ (${closed.length})`);
    const last = closed[closed.length - 1];
    lane.nextBar = forming ? forming.closeTime + 1 : last.closeTime + 1 + tfMs;
    if (trade && last.openTime <= lane.lastEvalBar) return null; // the exchange has not closed the candle yet

    // Evaluation always starts at the same candle (anchor), so a long-held position is never "forgotten"
    if (lane.anchor === null) lane.anchor = closed[Math.max(0, closed.length - LIVE_EVAL_BARS)].openTime;
    let first = closed.length - 1;
    while (first > 0 && closed[first - 1].openTime >= lane.anchor) first--;
    const evalBars = closed.length - first;

    // Higher-timeframe candles for the trend filter
    const htfCfg = normalizeHtf(p.config.htf);
    let htf: KlineData[] | null = null;
    if (htfApplies(htfCfg, tfMs / 60_000)) {
      const { filter } = htfIndicator(htfCfg);
      const htfMs = HTF_MINUTES[filter.interval] * 60_000;
      const want = Math.min(1500, htfWarmupBars(htfCfg) + Math.ceil((closed.length * tfMs) / htfMs) + 3);
      const cur = lane.htfKey === filter.interval ? lane.htf : [];
      lane.htfKey = filter.interval;
      if (cur.length < want) {
        lane.htf = await fetchLatest(symbol, filter.interval, want);
      } else {
        const fresh = await fetchLatest(symbol, filter.interval, 3);
        const hole = fresh.length > 0 && fresh[0].openTime > cur[cur.length - 1].openTime + htfMs;
        lane.htf = hole ? await fetchLatest(symbol, filter.interval, want) : mergeCandles(cur, fresh, Infinity);
      }
      htf = lane.htf;
    }

    const btc = p.config.btcFilter ? await loadBtc(btcBarsNeeded(closed.length, tfMs)) : null;

    const nowPrice = forming ? +forming.open : +last.close;
    const ev = evaluateLive({ preset: { ...p, symbol }, market: s.market, closed, nowPrice, htfKlines: htf, btcKlines: btc, evalBars });
    lane.lastEvalBar = last.openTime;
    lane.priceAt = Date.now();
    patchView(symbol, { evalInfo: ev, chart: { closed, forming }, price: forming ? +forming.close : +last.close, error: null });
    return ev;
  }, [log, tag, positionOf, patchView, loadBtc]);

  const decide = useCallback(async (lane: Lane, ev: LiveEval) => {
    const { symbol } = lane;
    const s = settingsRef.current;
    const pre = tag(symbol);
    const desired: Side | null = s.market === "spot" && ev.target === "short" ? null : ev.target;
    const pos = positionOf(symbol);

    if (lane.firstEval) {
      lane.firstEval = false;
      lane.prevTarget = desired;
      if (pos) {
        if (pos.side !== desired) {
          log("signal", `${pre}สถานะที่บอทถืออยู่ (${sideLabel(pos.side)}) ไม่ตรงกับกลยุทธ์ตอนนี้ (${sideLabel(desired)}) — ปิดสถานะ`);
          await closeWithRetry(symbol, "sync");
        } else {
          log("info", `${pre}ถือ ${sideLabel(pos.side)} ต่อจากรอบก่อน — ตรงกับกลยุทธ์`);
        }
      } else if (desired) {
        log("info", `${pre}กลยุทธ์กำลังถือ ${sideLabel(desired)} อยู่แล้ว${ev.heldSince ? ` (ตั้งแต่ ${new Date(ev.heldSince.time).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" })})` : ""} — บอทจะไม่ไล่ซื้อกลางทาง รอสัญญาณรอบใหม่`);
      } else {
        log("info", `${pre}กลยุทธ์ยังไม่ถือสถานะ — รอสัญญาณเข้า`);
      }
      return;
    }

    if (desired === lane.prevTarget) return;
    log("signal", `${pre}สัญญาณใหม่: ${sideLabel(lane.prevTarget)} → ${sideLabel(desired)}`, ev.reason ?? undefined);
    lane.prevTarget = desired;
    if (pos && pos.side !== desired) {
      const ok = await closeWithRetry(symbol, "signal");
      if (!ok) return;
    }
    if (desired && runningRef.current && !positionOf(symbol)) await openPosition(symbol, desired, ev);
  }, [log, tag, positionOf, closeWithRetry, openPosition]);

  /** Lanes the bot is looking after now */
  const active = useCallback(() => coinsRef.current.map(laneOf).filter((l) => !l.paused), [laneOf]);

  const schedule = useCallback((fn: () => void) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (!runningRef.current) return;
    const s = settingsRef.current;
    const now = Date.now();
    const next = Math.min(...active().map((l) => l.nextBar || Infinity));
    setNextBarAt(Number.isFinite(next) ? next : null);
    const untilBar = Number.isFinite(next) ? next - now + 2500 : Infinity;
    const wait = Math.max(1000, Math.min(s.pollSec * 1000, untilBar));
    timerRef.current = setTimeout(fn, wait);
  }, [active]);

  const halt = useCallback((why: string) => {
    log("error", why);
    runningRef.current = false;
    setRunning(false);
    setPhase("stopped");
  }, [log]);

  /** Give up on one coin — the bot stops when it was the only one left */
  const setAside = useCallback((lane: Lane, why: string) => {
    lane.paused = true;
    patchView(lane.symbol, { paused: true, error: why });
    const held = positionOf(lane.symbol);
    log("error", `${tag(lane.symbol)}${why} — บอทหยุดดูแลเหรียญนี้ เหรียญอื่นทำงานต่อ`, held ? "บอทยังถือเหรียญนี้อยู่ กรุณาตรวจสอบและปิดสถานะเองที่ Binance" : undefined);
    if (!active().length) halt("ไม่เหลือเหรียญที่ดูแลได้ — หยุดบอท");
  }, [active, halt, log, patchView, positionOf, tag]);

  /**
   * Between candle closes: refresh the candle in progress of the coin on screen, and the prices of what is held.
   * With several coins a failed request does not keep the others from being checked: it is handed back, with
   * whether anything answered at all.
   */
  const checkPrices = useCallback(async (skip: Set<string>): Promise<{ reached: boolean; error?: unknown }> => {
    const p = presetRef.current;
    if (!p) return { reached: false };
    const several = coinsRef.current.length > 1;
    const out: { reached: boolean; error?: unknown } = { reached: false };
    const failed = (err: unknown) => {
      if (!several) throw err;
      out.error ??= err;
    };
    const lanes = active().filter((l) => !skip.has(l.symbol));
    let shown = lanes.find((l) => l.symbol === viewingRef.current);
    if (shown) {
      const { symbol } = shown;
      try {
        const f = (await fetchLatest(symbol, p.interval, 2)).pop();
        if (f) {
          if (f.openTime > shown.lastEvalBar) {
            setViews((prev) => {
              const v = prev[symbol];
              return v?.chart ? { ...prev, [symbol]: { ...v, chart: { ...v.chart, forming: f } } } : prev;
            });
          }
          const pos = positionOf(symbol);
          // Signals come from the Spot chart; a Futures position is valued at the Futures price
          const now = pos?.market === "futures" ? await api.price("futures", symbol) : +f.close;
          patchView(symbol, { price: now, ...(shown.errors ? {} : { error: null }) });
          out.reached = true;
          if (pos?.stops) await checkStops(symbol, now);
        }
      } catch (err) {
        if (several) patchView(symbol, { error: errText(err).text });
        failed(err);
        shown = undefined; // its stops are still checked, with the other coins
      }
    }
    // The other coins held: one request for all of Spot, one each on Futures
    const held = lanes.filter((l) => l !== shown && positionOf(l.symbol));
    const spot = held.filter((l) => positionOf(l.symbol)!.market === "spot");
    if (spot.length) {
      const prices = await api.prices(spot.map((l) => coinOf(l.symbol))).catch((err) => { failed(err); return null; });
      if (prices) out.reached = true;
      for (const l of prices ? spot : []) {
        const now = prices![coinOf(l.symbol)];
        if (!(now > 0)) continue;
        patchView(l.symbol, { price: now });
        await checkStops(l.symbol, now);
      }
    }
    const futures = held.filter((l) => {
      const pos = positionOf(l.symbol);
      return pos?.market === "futures" && (pos.stops || Date.now() - l.priceAt >= IDLE_PRICE_MS);
    });
    for (const { item: l, value: now, error: err } of await inBatches(futures, PARALLEL, (x) => api.price("futures", x.symbol))) {
      if (err !== undefined) { failed(err); continue; }
      out.reached = true;
      if (!(now! > 0)) continue;
      l.priceAt = Date.now();
      patchView(l.symbol, { price: now! });
      await checkStops(l.symbol, now!);
    }
    return out;
  }, [active, checkStops, patchView, positionOf]);

  const tick = useCallback(async () => {
    if (!runningRef.current || tickingRef.current) return;
    tickingRef.current = true;
    const several = coinsRef.current.length > 1;
    const retryAt = () => Date.now() + settingsRef.current.pollSec * 1000 - 500;
    try {
      for (const lane of active()) {
        const retry = lane.retryClose;
        if (!retry || !positionOf(lane.symbol)) continue;
        if (retry.tries >= 5) {
          if (!several) return halt("ปิดสถานะไม่สำเร็จ 5 ครั้งติด — หยุดบอท กรุณาตรวจสอบและปิดสถานะเองที่ Binance");
          setAside(lane, "ปิดสถานะไม่สำเร็จ 5 ครั้งติด");
          continue;
        }
        await closeWithRetry(lane.symbol, retry.reason);
      }

      // Coins whose candle has closed: work them out side by side, then trade them one after another
      const due = active().filter((l) => Date.now() >= l.nextBar);
      const results = await inBatches(due, PARALLEL, (l) => evaluateLane(l, true));
      const evaluated = new Set<string>();
      for (const { item: lane, value: ev, error: err } of results) {
        if (err !== undefined) continue;
        evaluated.add(lane.symbol);
        if (!ev) lane.nextBar = Date.now() + 3000; // candle not closed on the exchange yet — retry soon
        else if (runningRef.current) {
          lane.errors = 0;
          await decide(lane, ev);
        }
      }
      const failed = results.filter((r) => r.error !== undefined);
      if (!several && failed.length) throw failed[0].error;

      const prices = runningRef.current ? await checkPrices(new Set(results.filter((r) => r.error === undefined).map((r) => r.item.symbol))) : { reached: true };
      // Is it the coin, or the connection? Anything else answering means it is the coin
      if ((failed.length || prices.error !== undefined) && !evaluated.size && !prices.reached) await api.prices(["BTC"]);
      if (failed.length) {
        for (const { item: lane, error: err } of failed) {
          const e = errText(err);
          lane.errors++;
          lane.nextBar = retryAt();
          patchView(lane.symbol, { error: e.text });
          if (lane.errors === 1) log("error", `${tag(lane.symbol)}ตรวจสัญญาณไม่สำเร็จ: ${e.text}`, e.detail);
          if (lane.errors >= 10) setAside(lane, `ตรวจสัญญาณไม่สำเร็จ 10 ครั้งติด: ${e.text}`);
        }
      }
      if (!runningRef.current) return;
      setLastCheck(Date.now());
      setPhase(positionsRef.current.length ? "holding" : "waiting");
      setError(prices.error !== undefined ? errText(prices.error).text : null);
      errorsRef.current = 0;
    } catch (err) {
      errorsRef.current++;
      // A candle that closed while nothing could be reached is asked for again at the usual pace, not every second
      for (const l of active()) if (l.nextBar && l.nextBar <= Date.now()) l.nextBar = retryAt();
      const e = errText(err);
      setError(e.text);
      log("error", `รอบตรวจล้มเหลว: ${e.text}`, e.detail);
      if (errorsRef.current >= 10 && runningRef.current) halt("ผิดพลาดติดกัน 10 รอบ — หยุดบอท");
    } finally {
      tickingRef.current = false;
      schedule(() => void tick());
    }
  }, [active, checkPrices, closeWithRetry, decide, evaluateLane, halt, log, patchView, positionOf, schedule, setAside, tag]);

  // ─── Controls ────────────────────────────────────────────
  /** Problems that prevent starting (empty = OK) */
  const blockers = useMemo(() => {
    const out: string[] = [];
    if (!creds) out.push("เชื่อมต่อ Binance API ก่อน");
    if (!preset) out.push("เลือกกลยุทธ์ที่ส่งมาจากหน้า Backtest");
    else {
      const b = presetBlocker(preset, settings.market);
      if (b) out.push(b);
      if (!settings.coins.every((c) => /^[A-Z0-9]+USDT$/.test(c)) && settings.coins.length > 1) out.push("เทรดหลายเหรียญได้เฉพาะคู่ USDT");
    }
    if (!(settings.amountUsdt > 0)) out.push("ใส่จำนวนเงินต่อไม้");
    if (settings.market === "futures" && !(settings.leverage >= 1 && settings.leverage <= 20)) out.push("Leverage ต้องอยู่ระหว่าง 1–20");
    const stray = preset ? positions.filter((p) => !coins.includes(p.symbol) || p.market !== settings.market) : [];
    if (stray.length) {
      out.push(`บอทยังถือ ${stray.map((p) => `${p.symbol} (${p.market})`).join(", ")} จากรอบก่อน — ปิดหรือล้างสถานะก่อนเปลี่ยนกลยุทธ์/ตลาด${stray.some((p) => !coins.includes(p.symbol)) ? "/เหรียญ" : ""}`);
    }
    const other = positions.find((p) => p.test !== settings.test);
    if (other) out.push(`สถานะที่ค้างอยู่เป็นโหมด${other.test ? "ทดสอบ" : "เงินจริง"} — ปิดหรือล้างสถานะก่อนสลับโหมด`);
    return out;
  }, [creds, preset, settings, positions, coins]);

  const start = useCallback(async () => {
    if (runningRef.current || blockers.length) return;
    const s = settingsRef.current;
    const p = presetRef.current!;
    const c = credsRef.current!;
    const list = coinsRef.current;
    setError(null);
    setPhase("starting");
    setBusy("กำลังเตรียมบอท…");
    try {
      const several = list.length > 1;
      const checked = await inBatches(list, PARALLEL, async (symbol) => {
        const rules = await rulesFor(s.market, symbol);
        if (rules.status !== "TRADING") throw new Error(`${symbol} ปิดการซื้อขายอยู่ (${rules.status})`);
        const orderValue = s.market === "futures" ? s.amountUsdt * s.leverage : s.amountUsdt;
        if (rules.minNotional && orderValue < rules.minNotional) {
          throw new Error(s.market === "futures"
            ? `มูลค่าสถานะ ${orderValue} USDT ต่ำกว่าขั้นต่ำของ ${symbol} Futures (${rules.minNotional} USDT) — เพิ่ม Margin หรือ Leverage`
            : `เงินต่อไม้ ${orderValue} USDT ต่ำกว่าขั้นต่ำของ ${symbol} (${rules.minNotional} USDT)`);
        }
        return rules;
      });
      const bad = checked.filter((x) => x.error !== undefined);
      if (bad.length && !several) throw bad[0].error;
      if (bad.length) throw new Error(`ใช้ไม่ได้ ${bad.length} เหรียญ เอาออกจากรายการก่อน: ${bad.map((x) => `${coinOf(x.item)} (${errText(x.error).text})`).join(" · ")}`);
      const quoteAsset = checked[0].value!.quoteAsset;
      if (s.market === "futures" && !s.test) {
        for (const symbol of list) {
          const r = await api.futuresPrepare(c, symbol, s.leverage);
          log("info", `ตั้งค่า Futures ${symbol}: Leverage ${r.leverage}x · ${r.marginType}`, r.notes.join(" · ") || undefined);
        }
      }
      const empty = list.filter((x) => !positionOf(x)).length;
      if (!s.test && empty) {
        // Not a blocker (money can be added later) — but say it now instead of failing at the first signal
        const free = s.market === "spot"
          ? parseFloat((await api.spotAccount(c)).balances.find((b) => b.asset === quoteAsset)?.free ?? "0")
          : (await api.futuresAccount(c)).availableBalance;
        const text = free.toLocaleString("en-US", { maximumFractionDigits: 2 });
        const place = s.market === "spot" ? "Spot" : "Futures";
        if (free < s.amountUsdt) {
          log("warn", `ยอด ${quoteAsset} พร้อมใช้ ${text} น้อยกว่าเงินต่อไม้ ${s.amountUsdt} — คำสั่งเปิดสถานะจะไม่สำเร็จจนกว่าจะเติมเงินเข้า ${place}`);
        } else if (free < s.amountUsdt * empty) {
          log("warn", `ยอด ${quoteAsset} พร้อมใช้ ${text} พอเปิดพร้อมกัน ${Math.floor(free / s.amountUsdt)} จาก ${empty} เหรียญ — เหรียญที่ให้สัญญาณหลังเงินหมดจะเปิดไม่ได้ (ถ้าให้พอทุกเหรียญต้องมี ${(s.amountUsdt * empty).toLocaleString("en-US")})`);
        }
      }
    } catch (err) {
      const e = errText(err);
      setError(e.text);
      log("error", `เริ่มบอทไม่สำเร็จ: ${e.text}`, e.detail);
      setPhase("stopped");
      setBusy(null);
      return;
    }
    setBusy(null);
    // Candles loaded by a preview are reused; the evaluation window starts fresh from now
    for (const symbol of list) {
      Object.assign(laneOf(symbol), { anchor: null, lastEvalBar: 0, nextBar: 0, firstEval: true, retryClose: null, errors: 0, paused: false, priceAt: 0 } satisfies Partial<Lane>);
      patchView(symbol, { paused: false, error: null });
    }
    errorsRef.current = 0;
    runningRef.current = true;
    setRunning(true);
    log("info",
      `เริ่มบอท ${s.test ? "โหมดทดสอบ (ไม่ใช้เงินจริง)" : "โหมดเงินจริง"} · ${p.indicatorName} · ${list.length > 1 ? `${list.length} เหรียญ (${list.map(coinOf).join(" ")})` : list[0]} ${p.interval} · ${s.market === "spot" ? "Spot" : `Futures ${s.leverage}x`} · ${s.amountUsdt} USDT/ไม้`);
    void tick();
  }, [blockers, rulesFor, laneOf, patchView, positionOf, log, tick]);

  const stop = useCallback((why?: string) => {
    if (!runningRef.current) return;
    runningRef.current = false;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    setRunning(false);
    setPhase("stopped");
    setNextBarAt(null);
    log("info", why ?? `หยุดบอท${positionsRef.current.length ? " — ยังถือสถานะอยู่ (ไม่ได้ปิดให้)" : ""}`);
  }, [log]);

  /** One evaluation without trading — "what would the bot do right now?" — of the coin on screen, or of all of them */
  const preview = useCallback(async (all = false) => {
    const list = all || !viewingRef.current ? coinsRef.current : [viewingRef.current];
    setBusy("กำลังคำนวณสัญญาณ…");
    setError(null);
    try {
      const got = await inBatches(list, PARALLEL, (symbol) => evaluateLane(laneOf(symbol), false));
      for (const x of got) if (x.error !== undefined) patchView(x.item, { error: errText(x.error).text });
      if (got.some((x) => x.error === undefined)) setLastCheck(Date.now());
    } finally {
      setBusy(null);
    }
  }, [evaluateLane, laneOf, patchView]);

  const closeNow = useCallback(async (symbol: string) => {
    await closeWithRetry(symbol, "manual");
  }, [closeWithRetry]);

  /** Drop the bot's record of a position without trading (already closed on Binance) */
  const forgetPosition = useCallback((symbol: string) => {
    if (!positionOf(symbol)) return;
    log("warn", `${tag(symbol)}ล้างสถานะของบอท (ไม่ได้ส่งคำสั่งไป Binance)`);
    setPosition(symbol, null);
    laneOf(symbol).retryClose = null;
  }, [log, tag, positionOf, laneOf, setPosition]);

  /** Look after a coin again that was set aside */
  const resumeCoin = useCallback((symbol: string) => {
    if (!runningRef.current) return;
    Object.assign(laneOf(symbol), { anchor: null, lastEvalBar: 0, nextBar: 0, firstEval: true, retryClose: null, errors: 0, paused: false } satisfies Partial<Lane>);
    patchView(symbol, { paused: false, error: null });
    log("info", `${tag(symbol)}กลับมาดูแลเหรียญนี้ต่อ`);
    schedule(() => void tick());
  }, [laneOf, patchView, log, tag, schedule, tick]);

  const clearHistory = useCallback(() => {
    setLogs([]);
    setTrades([]);
  }, []);

  // Clear evaluation when the strategy / market changes
  useEffect(() => {
    if (runningRef.current) return;
    setViews({});
    setError(null);
    for (const l of lanesRef.current.values()) l.anchor = null;
  }, [settings.presetId, settings.market]);

  // Network status
  useEffect(() => {
    const off = () => log("warn", "อินเทอร์เน็ตหลุด — บอทจะลองใหม่เมื่อกลับมาออนไลน์");
    const on = () => {
      log("info", "อินเทอร์เน็ตกลับมาแล้ว");
      if (runningRef.current) schedule(() => void tick());
    };
    window.addEventListener("offline", off);
    window.addEventListener("online", on);
    return () => {
      window.removeEventListener("offline", off);
      window.removeEventListener("online", on);
    };
  }, [log, schedule, tick]);

  // Phones (and sleeping laptops) freeze the page while it is not on screen: record how long the bot was away.
  // The timer that was due meanwhile fires by itself as soon as the page is back.
  useEffect(() => {
    if (!running) return;
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.visibilityState !== "visible") {
        hiddenAt = Date.now();
        return;
      }
      const away = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = 0;
      if (away < Math.max(60_000, settingsRef.current.pollSec * 2000)) return;
      const min = Math.round(away / 60_000);
      log("warn", `แอปไม่ได้อยู่บนหน้าจอ ${min >= 60 ? `${Math.floor(min / 60)} ชม. ${min % 60} นาที` : `${min} นาที`} — ช่วงนั้นบอทอาจไม่ได้ตรวจราคาและสัญญาณ`);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [running, log]);

  // Warn before leaving while running
  useEffect(() => {
    if (!running) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [running]);

  // Stop when the page unmounts
  useEffect(() => () => {
    runningRef.current = false;
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const stats = useMemo(() => {
    const list = trades.filter((t) => t.test === settings.test);
    const wins = list.filter((t) => t.pnlUsdt > 0).length;
    return {
      count: list.length,
      wins,
      winRate: list.length ? (wins / list.length) * 100 : 0,
      pnlUsdt: list.reduce((a, t) => a + t.pnlUsdt, 0),
    };
  }, [trades, settings.test]);

  /** Coins to list: the ones traded, and any still held from before */
  const listed = useMemo(() => [...coins, ...positions.map((p) => p.symbol).filter((s) => !coins.includes(s))], [coins, positions]);
  const viewing = picked && listed.includes(picked) ? picked : listed[0] ?? null;
  useEffect(() => { viewingRef.current = viewing; }, [viewing]);
  const view = (viewing && views[viewing]) || NO_VIEW;
  const position = positions.find((p) => p.symbol === viewing) ?? null;
  const unrealized = position ? unrealizedOf(position, view.price, settings.leverage) : null;

  return {
    loaded, settings, setSettings, preset, coins, listed, positions, views, logs, trades, stats,
    /** The coin on screen, and what is known of it */
    viewing, setViewing: setPicked, position, unrealized, evalInfo: view.evalInfo, chart: view.chart, price: view.price,
    running, phase, busy, lastCheck, nextBarAt, error: error ?? view.error, blockers,
    start, stop, preview, closeNow, forgetPosition, resumeCoin, clearHistory,
  };
}

export type Bot = ReturnType<typeof useBot>;
