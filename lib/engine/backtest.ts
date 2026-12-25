import { atr } from "./math";
import { CALM_SWING_PCT } from "./types";
import type {
  Bars,
  BacktestConfig,
  BacktestResult,
  BacktestStats,
  BacktestSummary,
  ExitReason,
  ExposureOutput,
  FillMode,
  GateReport,
  HtfFilter,
  HtfReport,
  PartStats,
  Side,
  SideStats,
  StopRule,
  TimeGrid,
  Trade,
  TradeEnds,
  TradeMode,
} from "./types";

interface OpenPosition {
  side: Side;
  /** Share of the account in the trade = `raw` × `part` */
  size: number;
  /** Size asked for by the strategy, before money management */
  raw: number;
  part: number;
  entryIdx: number;
  entryPrice: number;
  sl: number | null;
  tp: number | null;
  /** Absolute trailing distance (ATR mode) */
  trailDist: number | null;
  /** Best price reached since entry (high for long, low for short) */
  extreme: number;
  /** First bar on which intrabar stops may trigger */
  stopsFrom: number;
}

export interface RunOptions {
  /** First bar that may hold a position; earlier bars are warm-up */
  startIndex?: number;
  fill?: FillMode;
  /** Per-bar strategy explanations, copied onto trades */
  reasons?: (string | null)[] | null;
  warmupBars?: number;
  /**
   * Higher-timeframe state per bar (+1 bull / −1 bear / 0 unknown): new positions may only be
   * opened on its side. Closing is never blocked and open positions are not forced out on a flip.
   */
  regime?: ArrayLike<number> | null;
  /** Filter settings echoed into the result (required with `regime`) */
  htf?: HtfFilter | null;
  /** BTC filter: state per bar like `regime`; an entry needs both on its side */
  btc?: ArrayLike<number> | null;
  /**
   * What happens once the whole account is lost.
   *   stop     — nothing can be opened any more; the result stays at −100 % (backtests)
   *   continue — positions keep following the rules, because the live account did not start with this window;
   *              only the reported return is −100 % (bot, alerts)
   */
  afterRuin?: "stop" | "continue";
}

const DAY_MS = 86_400_000;

const sideSign = (s: Side) => (s === "long" ? 1 : -1);

/** Share of the account for a trade decided at bar `idx`: less money when a candle swings more than 1 % */
export function calmPart(atrNow: number | null | undefined, price: number): number {
  if (atrNow == null || !(atrNow > 0) || !(price > 0)) return 1;
  return Math.min(1, CALM_SWING_PCT / ((atrNow / price) * 100));
}

/**
 * Shared position book: compounding equity, trade log and mark-to-market curve.
 * Trade pnl% is per unit of notional (net of 2 × cost); equity moves by size × pnl%.
 *
 * The account can be lost, not more than lost: a position whose loss reaches everything in the account is
 * closed at that price ("liquidation") and nothing is opened after it. That happens to Shorts (the price
 * doubles) and to positions larger than the account.
 */
class Book {
  readonly trades: Trade[] = [];
  readonly curve: number[];
  equity = 1;
  pos: OpenPosition | null = null;
  barsInPos = 0;
  /** Bar where the account was lost */
  ruinedIdx: number | null = null;

  /** @param longHoldPct % of its size a Long pays per day it is held */
  constructor(private bars: Bars, private costPct: number, private opts: RunOptions, private longHoldPct = 0) {
    this.curve = new Array<number>(bars.length).fill(0);
  }

  /** Holding cost of the open position up to bar `i`, % of its size */
  private held(p: OpenPosition, i: number): number {
    if (p.side !== "long" || !(this.longHoldPct > 0)) return 0;
    return ((this.bars.time[i] - this.bars.time[p.entryIdx]) / DAY_MS) * this.longHoldPct;
  }

  /** No more trades: the money is gone */
  get stopped(): boolean {
    return this.ruinedIdx !== null && this.opts.afterRuin !== "continue";
  }

  private note(i: number | null): string | undefined {
    return i === null ? undefined : this.opts.reasons?.[i] || undefined;
  }

  private ruin(i: number) {
    this.ruinedIdx ??= i;
    this.equity = 0;
  }

  open(side: Side, raw: number, part: number, i: number, price: number, stopsFrom: number, levels?: { sl: number | null; tp: number | null; trailDist: number | null }) {
    this.pos = {
      side, size: raw * part, raw, part, entryIdx: i, entryPrice: price,
      sl: levels?.sl ?? null, tp: levels?.tp ?? null, trailDist: levels?.trailDist ?? null,
      extreme: price, stopsFrom,
    };
  }

  /** @param decided bar whose close the decision was made on (null: a price level was touched) */
  close(i: number, price: number, reason: ExitReason, decided: number | null) {
    const p = this.pos;
    if (!p) return;
    const gross = (sideSign(p.side) * (price - p.entryPrice) / p.entryPrice) * 100;
    let pnlPct = gross - 2 * this.costPct - this.held(p, i);
    const lost = (p.size * pnlPct) / 100 <= -1;
    // The loss cannot be larger than the account
    if (lost) pnlPct = -100 / p.size;
    this.trades.push({
      side: p.side,
      entryIdx: p.entryIdx,
      entryTime: this.bars.time[p.entryIdx],
      entryPrice: p.entryPrice,
      exitIdx: i,
      exitTime: this.bars.time[i],
      exitPrice: price,
      pnlPct,
      bars: i - p.entryIdx,
      exitReason: lost && reason !== "end" ? "liquidation" : reason,
      size: p.size,
      part: p.part,
      entryNote: this.note(p.entryIdx === 0 ? 0 : p.entryIdx - (p.stopsFrom === p.entryIdx ? 1 : 0)),
      exitNote: lost ? undefined : this.note(decided),
    });
    this.pos = null;
    if (lost) this.ruin(i);
    else this.equity = Math.max(0, this.equity * (1 + (p.size * pnlPct) / 100));
  }

  /** Price at which the open position has lost the whole account (null: it cannot) */
  private ruinPrice(p: OpenPosition, i: number): number | null {
    const move = 1 / p.size - (2 * this.costPct + this.held(p, i)) / 100;
    if (p.side === "short") return p.entryPrice * (1 + Math.max(0, move));
    // Coins bought with the account's own money survive any wick — only a loan can take them away
    return p.size > 1 ? p.entryPrice * (1 - Math.max(0, move)) : null;
  }

  /**
   * Call for every bar before other intrabar exits. `stop` = nearest protective price of the position on this
   * bar: when it is nearer than the ruin price it is reached first. Returns true when the position is gone.
   */
  checkRuin(i: number, stop: number | null): boolean {
    const p = this.pos;
    if (!p || i < p.stopsFrom || this.ruinedIdx !== null) return false;
    const at = this.ruinPrice(p, i);
    if (at === null) return false;
    const short = p.side === "short";
    if (short ? this.bars.high[i] < at : this.bars.low[i] > at) return false;
    if (stop !== null && (short ? stop < at : stop > at)) return false;
    if (this.opts.afterRuin === "continue") {
      this.ruin(i);
      return false;
    }
    this.close(i, short ? Math.max(this.bars.open[i], at) : Math.min(this.bars.open[i], at), "liquidation", null);
    // Rounding of the price above may leave a crumb
    this.ruin(i);
    return true;
  }

  mark(i: number) {
    const p = this.pos;
    if (p) {
      const unreal = (sideSign(p.side) * (this.bars.close[i] - p.entryPrice)) / p.entryPrice - this.held(p, i) / 100;
      this.curve[i] = (Math.max(0, this.equity * (1 + p.size * unreal)) - 1) * 100;
      this.barsInPos++;
    } else {
      this.curve[i] = (this.equity - 1) * 100;
    }
  }

  /** Force-close at the last bar; returns the side that was still open */
  finish(): Side | null {
    const n = this.bars.length;
    const openSide = this.pos?.side ?? null;
    if (this.pos && n > 0) {
      this.close(n - 1, this.bars.close[n - 1], "end", null);
      this.curve[n - 1] = (this.equity - 1) * 100;
    }
    return openSide;
  }
}

/**
 * Signal engine — per-bar +1 / −1 signals.
 *
 *   mode "long"  : +1 opens Long,  −1 closes Long
 *   mode "short" : −1 opens Short, +1 closes Short
 *   mode "both"  : +1 closes Short & opens Long, −1 closes Long & opens Short
 *   ±2 closes only (+2 a Short, −2 a Long) and never opens
 *
 * fill "close"    : act at the close of the signal bar (stops checked from the next bar)
 * fill "nextOpen" : act at the open of the following bar (stops checked from that bar)
 * Stop before take-profit when both are touched in one bar; gaps fill at the open.
 */
export function runBacktest(bars: Bars, signals: ArrayLike<number>, cfg: BacktestConfig, opts: RunOptions = {}): BacktestResult {
  const n = bars.length;
  const { open, high, low, close } = bars;
  const start = Math.max(0, Math.min(opts.startIndex ?? 0, Math.max(0, n - 1)));
  const fill: FillMode = opts.fill ?? "close";
  const costPct = Math.max(0, cfg.feesPct) + Math.max(0, cfg.slippagePct);
  const allowLong = cfg.mode !== "short";
  const allowShort = cfg.mode !== "long";
  const book = new Book(bars, costPct, opts, cfg.longHoldPct);

  const rules = [cfg.stopLoss, cfg.takeProfit, cfg.trailing];
  const calm = cfg.sizing === "calm";
  const atrArr = calm || rules.some((r) => r.kind === "atr") ? atr(bars.klines, 14) : null;
  const distance = (rule: StopRule, price: number, idx: number): number | null => {
    if (rule.kind === "none" || !(rule.value > 0)) return null;
    if (rule.kind === "pct") return (price * rule.value) / 100;
    const a = idx >= 0 ? atrArr?.[idx] : null;
    return a == null ? null : a * rule.value;
  };
  const trailLevel = (p: OpenPosition): number | null => {
    const t = cfg.trailing;
    if (t.kind === "none" || !(t.value > 0)) return null;
    if (t.kind === "pct") return p.side === "long" ? p.extreme * (1 - t.value / 100) : p.extreme * (1 + t.value / 100);
    if (p.trailDist === null) return null;
    return p.side === "long" ? p.extreme - p.trailDist : p.extreme + p.trailDist;
  };

  const enter = (side: Side, i: number, price: number) => {
    // ATR must be known when the order is placed: the signal bar's ATR
    const atrIdx = fill === "nextOpen" ? i - 1 : i;
    const sign = sideSign(side);
    const slD = distance(cfg.stopLoss, price, atrIdx);
    const tpD = distance(cfg.takeProfit, price, atrIdx);
    book.open(side, 1, calm && atrIdx >= 0 ? calmPart(atrArr?.[atrIdx], price) : 1, i, price, fill === "close" ? i + 1 : i, {
      sl: slD === null ? null : price - sign * slD,
      tp: tpD === null ? null : price + sign * tpD,
      trailDist: cfg.trailing.kind === "atr" ? distance(cfg.trailing, price, atrIdx) : null,
    });
  };

  const regime = opts.regime ?? null;
  const btc = opts.btc ?? null;
  let blocked = 0, btcBlocked = 0;
  /** sigIdx = bar the signal was decided on (i for close fill, i − 1 for next-open fill) */
  const act = (sig: number, i: number, price: number, sigIdx: number) => {
    const p = book.pos;
    // Exits are never filtered: a Sell still closes a Long while the higher timeframe is bullish
    if (p && cfg.exitOnOpposite && ((p.side === "long" && sig < 0) || (p.side === "short" && sig > 0))) {
      book.close(i, price, "signal", sigIdx);
    }
    if (!book.pos && !book.stopped) {
      const wanted = (sig === 1 && allowLong) || (sig === -1 && allowShort);
      if (!wanted) return;
      if (regime && regime[sigIdx] !== sig) { blocked++; return; }
      if (btc && btc[sigIdx] !== sig) { btcBlocked++; return; }
      enter(sig === 1 ? "long" : "short", i, price);
    }
  };

  let pending = 0;
  for (let i = start; i < n; i++) {
    // 1) Orders decided at the previous close
    if (fill === "nextOpen" && pending !== 0) { act(pending, i, open[i], i - 1); pending = 0; }

    // 2) Intrabar: account lost / stop / take-profit / trailing
    const p = book.pos;
    if (p && i >= p.stopsFrom) {
      const long = p.side === "long";
      const tl = trailLevel(p);
      let stop = p.sl;
      let reason: ExitReason = "stopLoss";
      if (tl !== null && (stop === null || (long ? tl > stop : tl < stop))) { stop = tl; reason = "trailing"; }
      if (!book.checkRuin(i, stop)) {
        if (long) {
          if (stop !== null && low[i] <= stop) book.close(i, Math.min(open[i], stop), reason, null);
          else if (p.tp !== null && high[i] >= p.tp) book.close(i, Math.max(open[i], p.tp), "takeProfit", null);
          else p.extreme = Math.max(p.extreme, high[i]);
        } else {
          if (stop !== null && high[i] >= stop) book.close(i, Math.max(open[i], stop), reason, null);
          else if (p.tp !== null && low[i] <= p.tp) book.close(i, Math.min(open[i], p.tp), "takeProfit", null);
          else p.extreme = Math.min(p.extreme, low[i]);
        }
      }
    }

    // 3) Signal at the close
    const sig = signals[i];
    if (sig) {
      if (fill === "close") act(sig, i, close[i], i);
      else pending = sig;
    }

    book.mark(i);
  }

  const openSide = book.finish();
  const sigArr = entrySignals(signals);
  for (let i = 0; i < start && i < sigArr.length; i++) sigArr[i] = 0;
  const stats = computeStats(bars, book, start, sigArr, openSide);
  return {
    ...stats,
    trades: book.trades,
    equityCurve: book.curve,
    signals: sigArr,
    reasons: opts.reasons ?? null,
    engine: "signal",
    fill,
    direction: cfg.mode,
    startIndex: start,
    warmupBars: opts.warmupBars ?? start,
    htf: htfReport(opts, start, n, blocked),
    btc: btc ? gateReport(btc, start, n, btcBlocked) : null,
  };
}

/**
 * Exposure engine — the strategy states its target position per bar (decided at the
 * close, executed at the next bar's open), like the v3 `simulateExposure` "next_open" mode.
 * With opts.fill = "close" the target is executed at the close of the same bar instead
 * (Pine strategies that enter on `close`); intrabar exits are applied first.
 * exitFill[i] closes the position inside bar i at that price (v4 SL/TP).
 * Cost is charged per side on the traded notional.
 */
export function runExposure(bars: Bars, out: ExposureOutput, cfg: BacktestConfig, direction: TradeMode, opts: RunOptions = {}): BacktestResult {
  const n = bars.length;
  const start = Math.max(0, Math.min(opts.startIndex ?? 0, Math.max(0, n - 1)));
  const costPct = Math.max(0, cfg.feesPct) + Math.max(0, cfg.slippagePct);
  const book = new Book(bars, costPct, opts, cfg.longHoldPct);
  const { exposure, exitFill } = out;
  const target = (i: number) => (i >= start && i < n ? (Number.isFinite(exposure[i]) ? exposure[i] : 0) : 0);

  const regime = opts.regime ?? null;
  const btc = opts.btc ?? null;
  let blocked = 0, btcBlocked = 0;
  const atrArr = cfg.sizing === "calm" ? atr(bars.klines, 14) : null;
  const closeFill = opts.fill === "close";
  /** Move to the target decided at the close of bar d, filling at `price` on bar i */
  const execute = (d: number, i: number, price: number) => {
    let tgt = target(d);
    const p = book.pos;
    if ((regime || btc) && tgt !== 0) {
      // Filters: a position already held on this side may stay (but not grow);
      // a new one opens only when the strategy itself enters, on the filters' side.
      const s = Math.sign(tgt);
      const own = !regime || regime[d] === s;
      const ok = own && (!btc || btc[d] === s);
      if (p && sideSign(p.side) === s) {
        if (!ok) tgt = s * Math.min(Math.abs(tgt), p.raw);
      } else if (!ok || target(d - 1) === tgt) {
        if (!ok && target(d - 1) !== tgt) { if (own) btcBlocked++; else blocked++; }
        tgt = 0;
      }
    }
    const cur = p ? sideSign(p.side) * p.raw : 0;
    if (tgt === cur) return;
    if (p && (tgt === 0 || Math.sign(tgt) !== sideSign(p.side))) book.close(i, price, "signal", d);
    if (tgt !== 0 && !book.pos) {
      if (book.stopped) return;
      // stopsFrom only positions the entry note: the decision bar is i (close fill) or i − 1 (next open)
      book.open(tgt > 0 ? "long" : "short", Math.abs(tgt), atrArr && d >= 0 ? calmPart(atrArr[d], price) : 1, i, price, closeFill ? i + 1 : i);
    } else if (tgt !== 0 && book.pos) {
      // Same side, different size: resize and pay cost on the change
      const q = book.pos;
      const delta = Math.abs(Math.abs(tgt) - q.raw) * q.part;
      book.equity = Math.max(0, book.equity * (1 - (delta * costPct) / 100));
      q.raw = Math.abs(tgt);
      q.size = q.raw * q.part;
    }
  };

  for (let i = start; i < n; i++) {
    // 1) next-open mode: execute the target set at the previous close, at this bar's open
    if (!closeFill) execute(i - 1, i, bars.open[i]);

    // 2) Exit inside the bar (stop / target touched)
    const ef = exitFill?.[i];
    const q = book.pos;
    const exits = !!q && ef != null && Number.isFinite(ef);
    const won = exits && sideSign(q.side) * (ef - q.entryPrice) >= 0;
    // Stop before target when a bar touches both, so only a losing exit can come before the ruin price
    if (!book.checkRuin(i, exits && !won ? ef : null) && exits) {
      book.close(i, ef, out.exitWhy?.[i] ?? (won ? "takeProfit" : "stopLoss"), i);
    }

    // 3) close mode: the strategy acts at this bar's close (after any intrabar exit)
    if (closeFill) execute(i, i, bars.close[i]);

    book.mark(i);
  }

  const openSide = book.finish();
  // Derived event markers: +1 when exposure rises, −1 when it falls
  const sigArr = new Array<number>(n).fill(0);
  for (let i = Math.max(1, start); i < n; i++) {
    const d = target(i) - target(i - 1);
    if (d > 0) sigArr[i] = 1;
    else if (d < 0) sigArr[i] = -1;
  }
  const stats = computeStats(bars, book, start, sigArr, openSide);
  return {
    ...stats,
    trades: book.trades,
    equityCurve: book.curve,
    signals: sigArr,
    reasons: opts.reasons ?? null,
    engine: "exposure",
    fill: closeFill ? "close" : "nextOpen",
    direction,
    startIndex: start,
    warmupBars: opts.warmupBars ?? start,
    htf: htfReport(opts, start, n, blocked),
    btc: btc ? gateReport(btc, start, n, btcBlocked) : null,
  };
}

function htfReport(opts: RunOptions, start: number, n: number, blocked: number): HtfReport | null {
  const r = opts.regime, f = opts.htf;
  if (!r || !f) return null;
  return { interval: f.interval, indicator: f.indicator, ...gateReport(r, start, n, blocked) };
}

function gateReport(state: ArrayLike<number>, start: number, n: number, blocked: number): GateReport {
  let bullBars = 0, bearBars = 0, unknownBars = 0;
  for (let i = start; i < n; i++) {
    if (state[i] === 1) bullBars++;
    else if (state[i] === -1) bearBars++;
    else unknownBars++;
  }
  return { blocked, bullBars, bearBars, unknownBars };
}

/**
 * Signals to show: rules with exit-only codes (±2) state their side on every bar while a condition holds,
 * so only the first bar of each side is a signal.
 */
function entrySignals(signals: ArrayLike<number>): number[] {
  const out = Array.from(signals);
  if (!out.some((s) => s === 2 || s === -2)) return out;
  let side = 0;
  for (let i = 0; i < out.length; i++) {
    const s = out[i];
    const entry = s === 1 || s === -1;
    if (entry && s === side) out[i] = 0;
    else if (entry) side = s;
    else {
      if (s && Math.sign(s) !== side) side = 0;
      out[i] = 0;
    }
  }
  return out;
}

function sideStats(trades: Trade[]): SideStats {
  const wins = trades.filter((t) => t.pnlPct > 0).length;
  const compounded = trades.reduce((eq, t) => Math.max(0, eq * (1 + (t.size * t.pnlPct) / 100)), 1);
  return {
    trades: trades.length,
    wins,
    losses: trades.length - wins,
    winRate: trades.length ? (wins / trades.length) * 100 : 0,
    returnPct: (compounded - 1) * 100,
    avgPnlPct: trades.length ? trades.reduce((s, t) => s + t.pnlPct, 0) / trades.length : 0,
  };
}

function computeStats(bars: Bars, book: Book, start: number, signals: number[], openSide: Side | null): BacktestStats {
  const n = bars.length;
  const trades = book.trades;
  const wins = trades.filter((t) => t.pnlPct > 0);
  const losses = trades.filter((t) => t.pnlPct <= 0);
  const grossWins = wins.reduce((s, t) => s + t.pnlPct, 0);
  const grossLosses = Math.abs(losses.reduce((s, t) => s + t.pnlPct, 0));

  let peak = 1;
  let maxDD = 0;
  for (let i = start; i < n; i++) {
    const eq = 1 + book.curve[i] / 100;
    if (eq > peak) peak = eq;
    if (peak > 0) maxDD = Math.max(maxDD, ((peak - eq) / peak) * 100);
  }

  const rets = trades.map((t) => t.pnlPct);
  const mean = rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : 0;
  const variance = rets.length > 1 ? rets.reduce((s, r) => s + (r - mean) ** 2, 0) / (rets.length - 1) : 0;

  let lastSignal: BacktestStats["lastSignal"] = null;
  for (let i = signals.length - 1; i >= start; i--) {
    if (signals[i] === 1 || signals[i] === -1) {
      lastSignal = { dir: signals[i] as 1 | -1, barsAgo: signals.length - 1 - i };
      break;
    }
  }

  const c = bars.close;
  const evalBars = Math.max(0, n - start);
  return {
    totalReturnPct: (book.equity - 1) * 100,
    winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
    wins: wins.length,
    losses: losses.length,
    totalTrades: trades.length,
    maxDrawdownPct: maxDD,
    sharpeRatio: variance === 0 ? 0 : mean / Math.sqrt(variance),
    profitFactor: grossLosses === 0 ? (grossWins > 0 ? Infinity : 0) : grossWins / grossLosses,
    avgWinPct: wins.length ? grossWins / wins.length : 0,
    avgLossPct: losses.length ? -grossLosses / losses.length : 0,
    avgBarsHeld: trades.length ? trades.reduce((s, t) => s + t.bars, 0) / trades.length : 0,
    bestTradePct: trades.length ? Math.max(...rets) : 0,
    worstTradePct: trades.length ? Math.min(...rets) : 0,
    buyAndHoldPct: n - start >= 2 ? ((c[n - 1] - c[start]) / c[start]) * 100 : 0,
    exposurePct: evalBars ? (book.barsInPos / evalBars) * 100 : 0,
    long: sideStats(trades.filter((t) => t.side === "long")),
    short: sideStats(trades.filter((t) => t.side === "short")),
    openSide,
    lastSignal,
    ruinedAt: book.ruinedIdx === null ? null : bars.time[book.ruinedIdx],
  };
}

/** Fewest evaluated bars on each side of a split for its two parts to mean anything */
const MIN_PART_BARS = 30;

/**
 * One backtest read as two periods: the bars before `splitAt` and the bars from it on. Nothing is run again —
 * the return of each part comes from the mark-to-market equity curve (a position open across the split counts
 * in both, each with its own share), trades belong to the part they were closed in.
 * Returns undefined when one of the parts would be too short.
 */
export function splitStats(bars: Bars, r: BacktestResult, splitAt: number): BacktestSummary["parts"] {
  const n = bars.length;
  const start = r.startIndex;
  const split = Math.floor(splitAt);
  if (!(split - start >= MIN_PART_BARS && n - split >= MIN_PART_BARS)) return undefined;
  const eq = (i: number) => 1 + r.equityCurve[i] / 100;
  const part = (from: number, to: number, base: number): PartStats => {
    // `base` = equity when the part begins; bars from..to-1 belong to it
    let peak = base;
    let dd = 0;
    for (let i = from; i < to; i++) {
      const e = eq(i);
      if (e > peak) peak = e;
      if (peak > 0) dd = Math.max(dd, ((peak - e) / peak) * 100);
    }
    const trades = r.trades.filter((t) => t.exitIdx >= from && t.exitIdx < to);
    const first = bars.close[Math.max(start, from - 1)];
    return {
      ret: base > 0 ? (eq(to - 1) / base - 1) * 100 : 0,
      n: trades.length,
      win: trades.length ? (trades.filter((t) => t.pnlPct > 0).length / trades.length) * 100 : 0,
      dd,
      hold: first > 0 ? ((bars.close[to - 1] - first) / first) * 100 : 0,
    };
  };
  return { a: part(start, split, 1), b: part(split, n, eq(split - 1)) };
}

/**
 * A per-bar series read at the times of a grid, so runs on different coins can be added up: at each time the value
 * of the last bar closed by then — 0 before the first bar (the money waits), the last value after the last bar.
 */
export function onGrid(time: ArrayLike<number>, values: ArrayLike<number>, tfMs: number, g: TimeGrid): Float32Array {
  const out = new Float32Array(g.n);
  let i = -1;
  for (let k = 0; k < g.n; k++) {
    const at = k === g.n - 1 ? Infinity : g.start + (k + 1) * g.step;
    while (i + 1 < time.length && time[i + 1] + tfMs <= at) i++;
    out[k] = i < 0 ? 0 : values[i];
  }
  return out;
}

/** One calendar year of a test: what the strategy made and what holding made, both from that year's own start */
export interface YearRow {
  year: number;
  ret: number;
  hold: number;
  /** Days tested, when the test covers only a part of this year (null = the whole year) */
  days: number | null;
}

/** Start and end of a year may miss this much and still count as the whole year */
const YEAR_SLACK = 7 * DAY_MS;

/**
 * An equity curve and its buy & hold line (both in % from the start) cut into calendar years (UTC, like the daily
 * candles). `time[i]` = when the value i was reached. The years multiplied together give the total again.
 */
export function byYear(time: ArrayLike<number>, curve: ArrayLike<number>, hold: ArrayLike<number>, start: number): YearRow[] {
  const out: YearRow[] = [];
  const n = Math.min(time.length, curve.length, hold.length);
  let eq = 1, held = 1, from = start;
  for (let i = 0; i < n; i++) {
    // A value reached exactly at midnight on 1 January closes the year before
    const year = new Date(time[i] - 1).getUTCFullYear();
    if (i + 1 < n && new Date(time[i + 1] - 1).getUTCFullYear() === year) continue;
    const eqEnd = 1 + curve[i] / 100, heldEnd = 1 + hold[i] / 100;
    out.push({
      year,
      ret: eq > 0 ? (eqEnd / eq - 1) * 100 : 0,
      hold: held > 0 ? (heldEnd / held - 1) * 100 : 0,
      days: from > Date.UTC(year, 0, 1) + YEAR_SLACK || time[i] < Date.UTC(year + 1, 0, 1) - YEAR_SLACK
        ? Math.max(1, Math.round((time[i] - from) / DAY_MS)) : null,
    });
    eq = eqEnd; held = heldEnd; from = time[i];
  }
  return out;
}

/** The same for one backtest (`tfMs` = length of its candles) */
export function yearsOf(bars: Bars, r: BacktestResult, tfMs: number): YearRow[] {
  const from = r.startIndex;
  const c0 = bars.close[from];
  if (bars.length - from < 2 || !(c0 > 0)) return [];
  return byYear(bars.time.slice(from).map((t) => t + tfMs), r.equityCurve.slice(from), bars.close.slice(from).map((c) => (c / c0 - 1) * 100), bars.time[from]);
}

/** The best and the worst trade of a run */
export function tradeEnds(trades: Trade[]): TradeEnds {
  let best: Trade | null = null, worst: Trade | null = null;
  for (const t of trades) {
    if (t.pnlPct > (best?.pnlPct ?? 0)) best = t;
    if (t.pnlPct < (worst?.pnlPct ?? 0)) worst = t;
  }
  const cut = (t: Trade | null) => t && { side: t.side, entryTime: t.entryTime, entryPrice: t.entryPrice, exitTime: t.exitTime, exitPrice: t.exitPrice, pnlPct: t.pnlPct };
  return { best: cut(best), worst: cut(worst) };
}

/** The account was lost: nothing after that point counts */
export const isRuined = (r: { totalReturnPct: number }) => r.totalReturnPct <= -99.995;

/**
 * Results stored before the engine stopped at zero could show a gain after the money was gone (a fall of 100% or
 * more on the way). Read as what they were: everything lost.
 */
export function fixOldRuin<T extends { totalReturnPct: number; maxDrawdownPct: number; spark?: number[] }>(s: T): T {
  if (!(s.maxDrawdownPct >= 100) || isRuined(s)) return s;
  const at = s.spark?.findIndex((v) => v <= -100) ?? -1;
  return {
    ...s, totalReturnPct: -100, maxDrawdownPct: 100,
    ...(at >= 0 ? { spark: s.spark!.map((v, i) => (i >= at ? -100 : v)) } : {}),
  };
}

export function toSummary(r: BacktestResult, points = 48): BacktestSummary {
  // Drop the heavy per-bar arrays and keep a sparkline of the evaluated window
  const { trades: _t, equityCurve, signals: _s, reasons: _r, ...stats } = r;
  void _t; void _s; void _r;
  const spark: number[] = [];
  const from = r.startIndex;
  const n = equityCurve.length;
  const len = n - from;
  if (len > 0) {
    const step = Math.max(1, Math.floor(len / points));
    for (let i = from; i < n; i += step) spark.push(equityCurve[i]);
    if ((n - 1 - from) % step !== 0) spark.push(equityCurve[n - 1]);
  }
  return { ...stats, spark };
}
