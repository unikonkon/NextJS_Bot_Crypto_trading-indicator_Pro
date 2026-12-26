/**
 * What comes next: the price at which the strategy would act on the candle in progress, and when that is likely.
 *
 * Price — exact, from the rules themselves: the candle is closed at one price after another and the strategy is run
 *   on each, until the price where its decision changes is found. Works for every indicator without knowing its formula.
 * Time — an estimate: the coin's own recent candles are put together in a new order many times over, the strategy is
 *   run on each of those futures, and the dates of its next move are read off. Nobody knows when a price is reached;
 *   checked on past data, the real date fell inside the middle half about half of the time (which is what it says).
 *
 * Runs in the backtest worker. Pure.
 */
import type { KlineData } from "@/lib/types/kline";
import { toBars } from "./math";
import { ComputeCache, detectTfMinutes, getIndicator, htfApplies, htfWarmupBars, normalizeParams, warmupOf } from "./registry";
import type { RunJob } from "./runner";
import { HTF_MINUTES, type BacktestResult, type Bars, type ExitReason, type ExtraSets, type HtfInterval, type Side, type Trade } from "./types";

export interface AheadInput {
  /** When the bars were loaded: a last candle that closes later than this is still in progress */
  now: number;
  /** The chart is BTC itself, so the BTC filter follows the chart's price (else BTC is kept on its side of the line) */
  isBtc?: boolean;
}

/** Closing prices of the candle in progress that make the strategy act (null = no limit on that side) */
export interface PriceZone {
  from: number | null;
  to: number | null;
  /** The latest price is inside: it happens if the candle closes here */
  inside: boolean;
  /** A stop / target: it happens when the price touches the limit, without waiting for the close */
  touch: Extract<ExitReason, "stopLoss" | "takeProfit" | "trailing" | "liquidation"> | null;
}

/** Middle half of the simulated dates (ms, close of the deciding candle); null = later than the simulation reaches */
export interface AheadWhen {
  early: number | null;
  mid: number | null;
  late: number | null;
  /** Price at that moment in the simulations that got there: the middle one */
  price: number | null;
  /** Part of the simulations in which it happened before `horizon`, 0–1 */
  share: number;
}

export interface AheadMove {
  /** The strategy could act this way from where it stands (nothing held and Long only: there is nothing to sell) */
  possible: boolean;
  /** Where it really acts, filters and stops included: nearest below and above the price */
  zones: PriceZone[];
  /** Where the indicator alone gives the signal, when a filter or having nothing to close keeps the strategy from acting */
  signal: PriceZone | null;
  /** The indicator is on this side already: its signal came earlier */
  already: boolean;
  when: AheadWhen | null;
}

export interface Ahead {
  /** Latest price */
  price: number;
  /** What the strategy holds by the last closed candle */
  held: Side | null;
  /** When the candle in progress closes */
  barClose: number;
  up: AheadMove;
  down: AheadMove;
  /** End of the simulated time, and how many futures were tried (0 = too slow or too few candles: no dates) */
  horizon: number;
  sims: number;
}

type Run = (cache: ComputeCache, job: RunJob) => BacktestResult;
type Pos = -1 | 0 | 1;

const HORIZON = 300;
const SIMS = 60;
const MIN_SIMS = 24;
/** Candles the futures are made of, and how many in a row are taken together */
const POOL_BARS = 600;
const MIN_POOL = 120;
const BLOCK = 6;
/** One candle is not asked to move further than this many times the usual */
const MAX_MOVES = 8;
const GRID = 16;
/** Time limits, ms */
const PRICE_BUDGET = 700;
const SIM_BUDGET = 1000;
/** One run of the strategy may take this long; a slower one is not worked out at all */
const RUN_LIMIT = 600;
const WARM_MARGIN = 500;

const posOf = (s: Side): Pos => (s === "long" ? 1 : -1);
/** Bar at whose close it was decided (a next-open order is decided one bar before it is filled) */
const decidedIn = (t: Trade, nextOpen: boolean) => (nextOpen ? t.entryIdx - 1 : t.entryIdx);
const decidedOut = (t: Trade, nextOpen: boolean) => (t.exitReason === "end" ? Infinity : nextOpen && t.exitReason === "signal" ? t.exitIdx - 1 : t.exitIdx);

/** Position after everything decided up to the close of bar `i` */
function after(r: BacktestResult, i: number): { pos: Pos; trade: Trade | null } {
  const nextOpen = r.fill === "nextOpen";
  for (let k = r.trades.length - 1; k >= 0; k--) {
    const t = r.trades[k];
    if (decidedIn(t, nextOpen) > i) continue;
    return decidedOut(t, nextOpen) > i ? { pos: posOf(t.side), trade: t } : { pos: 0, trade: t };
  }
  return { pos: 0, trade: null };
}

const bar = (like: KlineData, openTime: number, tfMs: number, o: number, h: number, l: number, c: number, volume: number): KlineData => {
  const part = +like.volume > 0 ? volume / +like.volume : 0;
  const scale = (v: string, by: number) => String(+v * by);
  const priced = part * (+like.close > 0 ? c / +like.close : 1);
  return {
    openTime, closeTime: openTime + tfMs - 1, open: String(o), high: String(h), low: String(l), close: String(c), volume: String(volume),
    quoteAssetVolume: scale(like.quoteAssetVolume, priced), numberOfTrades: like.numberOfTrades,
    takerBuyBaseVolume: scale(like.takerBuyBaseVolume, part), takerBuyQuoteVolume: scale(like.takerBuyQuoteVolume, priced),
  };
};

const nextClose = (open: number, interval: HtfInterval): number => {
  if (interval !== "1M") return open + HTF_MINUTES[interval] * 60_000 - 1;
  const d = new Date(open);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - 1;
};

/** Larger candles carried on with the chart's new ones: the one in progress is updated, later ones are built */
function extend(htf: KlineData[], interval: HtfInterval, added: KlineData[]): KlineData[] {
  const out = htf.slice();
  if (!out.length) return out;
  // Candles after the first new one would be from the real future of a past date
  while (out.length > 1 && out[out.length - 1].openTime > added[0].openTime) out.pop();
  let cur = out[out.length - 1];
  for (const k of added) {
    if (k.openTime <= cur.closeTime) {
      cur = { ...cur, high: String(Math.max(+cur.high, +k.high)), low: String(Math.min(+cur.low, +k.low)), close: k.close, volume: String(+cur.volume + (k === added[0] ? 0 : +k.volume)) };
      out[out.length - 1] = cur;
      continue;
    }
    let open = cur.closeTime + 1;
    while (nextClose(open, interval) < k.openTime) open = nextClose(open, interval) + 1;
    cur = { ...k, openTime: open, closeTime: nextClose(open, interval) };
    out.push(cur);
  }
  return out;
}

/** Small repeatable random numbers: the same candles always give the same dates */
function random(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function lookAhead(cache: ComputeCache, job: RunJob, input: AheadInput, run: Run): Ahead | null {
  const def = getIndicator(job.indicatorId);
  const all = cache.dataBars.klines;
  if (!def || all.length < 100) return null;
  const params = normalizeParams(def, job.params);
  const tf = detectTfMinutes(cache.dataBars);
  const tfMs = tf * 60_000;
  if (!(tfMs > 0)) return null;

  const last = all[all.length - 1];
  const forming = last.closeTime > input.now ? last : null;
  const closed = forming ? all.slice(0, -1) : all;
  const prev = closed[closed.length - 1];
  const price = +last.close;
  const start: KlineData = forming ?? bar(prev, prev.closeTime + 1, tfMs, price, price, price, price, 0);

  const real: RunJob = { indicatorId: job.indicatorId, params, config: job.config, full: true, probe: true };
  const filtered = htfApplies(job.config.htf, tf) || !!job.config.btcFilter;
  const none = { kind: "none" as const, value: 0 };
  /** The indicator by itself: both ways, no filter, no stops */
  const alone: RunJob = { ...real, config: { ...job.config, mode: "both", exitOnOpposite: true, stopLoss: none, takeProfit: none, trailing: none, btcFilter: false, htf: { ...job.config.htf, enabled: false } } };

  // ─── Fewest candles that still give the position the whole test gives ───
  const lastClosed = closed.length - 1;
  const want = after(run(cache, { ...real, evalBars: job.evalBars }), lastClosed);
  const wantAlone = after(run(cache, { ...alone, evalBars: job.evalBars }), lastClosed).pos;
  const warm = warmupOf(def, params, tf) + WARM_MARGIN;
  const sets = cache.extraKlines();
  const htfIv = htfApplies(job.config.htf, tf) ? job.config.htf.interval : null;
  /** A cache on `base` + new candles, with the filters' candles carried on */
  const build = (base: KlineData[], added: KlineData[]): ComputeCache => {
    const c = new ComputeCache(toBars([...base, ...added]), 4);
    const more: ExtraSets<Bars> = {};
    if (htfIv && sets[htfIv]) {
      const from = base[0].openTime - htfWarmupBars(job.config.htf) * HTF_MINUTES[htfIv] * 60_000;
      const cut = sets[htfIv]!.findIndex((k) => k.closeTime >= from);
      more[htfIv] = toBars(extend(cut > 0 ? sets[htfIv]!.slice(cut) : sets[htfIv]!, htfIv, added));
    }
    if (job.config.btcFilter && sets.btc?.length) {
      const btc = sets.btc;
      const end = btc[btc.length - 1];
      more.btc = toBars(extend(btc, "1d", input.isBtc ? added : added.map((k) => ({ ...k, open: end.close, high: end.close, low: end.close, close: end.close }))));
    }
    c.setHtf(more);
    return c;
  };
  const flat = bar(start, start.openTime, tfMs, +start.open, +start.open, +start.open, +start.open, 0);

  let base = closed;
  let evalBars = 300;
  for (; ; evalBars *= 2) {
    const whole = evalBars + warm >= closed.length || (!!job.evalBars && evalBars >= job.evalBars);
    base = whole ? closed : closed.slice(closed.length - evalBars - warm);
    if (whole) evalBars = job.evalBars ?? closed.length;
    const g = base.length - 1;
    const c = build(base, [flat]);
    const t = performance.now();
    const got = after(run(c, { ...real, evalBars: evalBars + 1 }), g);
    if (performance.now() - t > RUN_LIMIT) return null;
    const same = got.pos === want.pos && (got.pos === 0 || got.trade?.entryTime === want.trade?.entryTime);
    if (whole || (same && after(run(c, { ...alone, evalBars: evalBars + 1 }), g).pos === wantAlone)) break;
  }
  const g = base.length - 1;
  const held = want.pos;

  // ─── Usual move of a candle, from the closed ones ───
  const recent = closed.slice(-Math.min(POOL_BARS + 1, closed.length));
  let sum = 0;
  for (let i = 1; i < recent.length; i++) sum += Math.log(+recent[i].close / +recent[i - 1].close) ** 2;
  const move = Math.sqrt(sum / Math.max(1, recent.length - 1)) || 0.001;
  const left = Math.min(1, Math.max(0, (start.closeTime + 1 - input.now) / tfMs));
  const avgVolume = recent.slice(-50).reduce((n, k) => n + +k.volume, 0) / Math.min(50, recent.length);
  const volume = +start.volume + left * avgVolume;

  const direction = run(cache, { ...real, evalBars: job.evalBars }).direction;
  /** The indicator by itself can stand elsewhere than the strategy: filters, stops, one side only */
  const separate = filtered || direction !== "both" || wantAlone !== held || [job.config.stopLoss, job.config.takeProfit, job.config.trailing].some((s) => s.kind !== "none");

  // ─── Price: close the candle at x and see ───
  interface Outcome { pos: Pos; alone: Pos; why: ExitReason | null }
  const seen = new Map<number, Outcome>();
  const outcome = (x: number): Outcome => {
    const known = seen.get(x);
    if (known) return known;
    const k = bar(forming ?? prev, start.openTime, tfMs, +start.open, Math.max(+start.high, x), Math.min(+start.low, x), x, volume);
    const tail = bar(k, k.closeTime + 1, tfMs, x, x, x, x, 0);
    const c = build(base, [k, tail]);
    const r = run(c, { ...real, evalBars: evalBars + 2 });
    const a = after(r, g + 1);
    const out = r.trades.find((t) => t.exitIdx === g + 1 && t.exitReason !== "end" && t.exitReason !== "signal" && posOf(t.side) === held);
    const o: Outcome = { pos: a.pos, alone: separate ? after(run(c, { ...alone, evalBars: evalBars + 2 }), g + 1).pos : a.pos, why: out?.exitReason ?? null };
    seen.set(x, o);
    return o;
  };

  const t0 = performance.now();
  const span = Math.min(0.4, Math.max(0.005, MAX_MOVES * move));
  const points = Array.from({ length: 2 * GRID + 1 }, (_, i) => price * (1 + (span * (i - GRID)) / GRID));
  const tried: number[] = [];
  // From the price outwards, so a slow indicator still gets the nearest prices
  for (let k = 0; k <= GRID; k++) {
    if (k > 2 && performance.now() - t0 > PRICE_BUDGET) break;
    for (const i of k ? [GRID - k, GRID + k] : [GRID]) { outcome(points[i]); tried.push(points[i]); }
  }
  tried.sort((a, b) => a - b);
  const edge = (yes: number, no: number, ok: (o: Outcome) => boolean): number => {
    for (let k = 0; k < 18 && Math.abs(yes - no) > price * 5e-5; k++) {
      const m = (yes + no) / 2;
      if (ok(outcome(m))) yes = m; else no = m;
    }
    return yes;
  };
  const zonesOf = (ok: (o: Outcome) => boolean): PriceZone[] => {
    const all: PriceZone[] = [];
    for (let i = 0; i < tried.length; i++) {
      if (!ok(outcome(tried[i]))) continue;
      let j = i;
      while (j + 1 < tried.length && ok(outcome(tried[j + 1]))) j++;
      const from = i > 0 ? edge(tried[i], tried[i - 1], ok) : null;
      const to = j + 1 < tried.length ? edge(tried[j], tried[j + 1], ok) : null;
      // What happens at the end nearest to the price
      const near = outcome(from !== null && from > price ? from : to !== null && to < price ? to : tried[i]);
      all.push({ from, to, inside: (from === null || from <= price) && (to === null || to >= price), touch: near.why as PriceZone["touch"] });
      i = j;
    }
    const inside = all.find((z) => z.inside);
    if (inside) return [inside];
    const above = all.find((z) => z.from !== null && z.from > price);
    const below = all.filter((z) => z.to !== null && z.to < price).pop();
    return [below, above].filter((z): z is PriceZone => !!z);
  };

  const allows = (d: Pos, direction: string) => (d === 1 ? direction !== "short" : direction !== "long");
  const isMove = (d: 1 | -1) => (o: Outcome) => (d === 1 ? o.pos > held : o.pos < held);
  const possible = (d: 1 | -1) => held === -d || (held === 0 && allows(d, direction));
  const moveOf = (d: 1 | -1): AheadMove => {
    const can = possible(d);
    const zones = can ? zonesOf(isMove(d)) : [];
    const already = wantAlone === d;
    // Nothing to close here: the point where the indicator itself lets go counts as its signal
    const gives = (o: Outcome) => o.alone === d || (!can && wantAlone === -d && o.alone === 0);
    const signal = !zones.length && !already && held !== d ? zonesOf(gives)[0] ?? null : null;
    return { possible: can, zones, signal, already, when: null };
  };
  const up = moveOf(1), down = moveOf(-1);

  // ─── Time: the same strategy on many futures made of the coin's own candles ───
  const pool = recent.length - 1;
  const hits: Record<"up" | "down", { at: number; price: number }[]> = { up: [], down: [] };
  let sims = 0;
  if (pool >= MIN_POOL && (up.possible || down.possible)) {
    const rnd = random(prev.openTime / 60_000);
    const t1 = performance.now();
    for (; sims < SIMS; sims++) {
      // Too slow to finish enough of them: no dates rather than dates from a handful
      if (performance.now() - t1 > SIM_BUDGET && (sims >= MIN_SIMS || sims < 4)) break;
      if (sims === 4 && ((performance.now() - t1) / 4) * MIN_SIMS > 3 * SIM_BUDGET) break;
      const added: KlineData[] = [];
      let c = price, t = start.openTime;
      while (added.length < HORIZON) {
        const from = 1 + Math.floor(rnd() * (pool - BLOCK + 1));
        for (let q = 0; q < BLOCK && added.length < HORIZON; q++) {
          const src = recent[from + q], before = +recent[from + q - 1].close;
          // Only the rest of the candle in progress is still to come
          const part = added.length ? 1 : Math.sqrt(left);
          const rel = (v: string) => c * Math.pow(+v / before, part);
          const close = rel(src.close);
          added.push(added.length
            ? bar(src, t, tfMs, rel(src.open), rel(src.high), rel(src.low), close, +src.volume)
            : bar(forming ?? src, t, tfMs, +start.open, Math.max(+start.high, close), Math.min(+start.low, close), close, volume));
          c = close;
          t += tfMs;
        }
      }
      const r = run(build(base, added), { ...real, evalBars: evalBars + HORIZON });
      const nextOpen = r.fill === "nextOpen";
      let upAt = 0, downAt = 0;
      const note = (d: Pos, i: number, p: number) => {
        if (i <= g || i > g + HORIZON) return;
        if (d === 1 && !upAt) { upAt = i; hits.up.push({ at: added[i - g - 1].closeTime + 1, price: p }); }
        if (d === -1 && !downAt) { downAt = i; hits.down.push({ at: added[i - g - 1].closeTime + 1, price: p }); }
      };
      // Only the first thing it does from where it stands now
      for (const trade of r.trades) {
        const s = posOf(trade.side), i = decidedIn(trade, nextOpen), o = decidedOut(trade, nextOpen);
        if (held === 0 && i > g) { note(s, i, trade.entryPrice); if (up.possible !== down.possible || (upAt && downAt)) break; }
        if (held === s && i <= g && o > g && o !== Infinity) { note(-s as Pos, o, trade.exitPrice); break; }
      }
    }
    if (sims < MIN_SIMS) sims = 0;
  }
  const whenOf = (m: AheadMove, list: { at: number; price: number }[]): AheadWhen | null => {
    if (!sims || !m.possible) return null;
    const at = list.map((h) => h.at).sort((a, b) => a - b);
    const q = (p: number) => at[Math.floor(p * sims)] ?? null;
    const prices = list.map((h) => h.price).sort((a, b) => a - b);
    return { early: q(0.25), mid: q(0.5), late: q(0.75), price: prices[prices.length >> 1] ?? null, share: at.length / sims };
  };
  up.when = whenOf(up, hits.up);
  down.when = whenOf(down, hits.down);

  return {
    price, held: held === 1 ? "long" : held === -1 ? "short" : null, barClose: start.closeTime + 1, up, down,
    horizon: start.openTime + HORIZON * tfMs, sims,
  };
}
