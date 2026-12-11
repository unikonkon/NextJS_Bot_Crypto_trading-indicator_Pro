/**
 * The alert log read as positions: which alert opened a position, which one closed it, and what it made.
 * Pure (no storage, no network) — used by the /alerts page.
 *
 * Prices are the ones in the alerts themselves ("ราคาตอนนี้" — what a market order would have got at that
 * moment), so the result is what following the alerts would have given, before fees.
 */
import type { Side } from "@/lib/engine/types";
import type { AlertLog, AlertMarket, AlertsView, LogSignal } from "./types";

type Watch = AlertsView["watches"][number];

const SIDE_OF: Record<string, Side | null> = { Long: "long", Short: "short", "ว่าง": null };

/**
 * The alert as data. Entries written before `signal` was stored are read back from their text
 * (title "BTCUSDT 1h · เข้า Long", body "<indicator> · Spot\nราคาตอนนี้ 46,928.11 · ว่าง → Long\n…").
 */
export function signalOf(log: AlertLog): LogSignal | null {
  if (log.kind !== "signal") return null;
  if (log.signal) return log.signal;
  const head = /^(\S+) (\S+) · /.exec(log.title);
  const lines = log.body.split("\n");
  const first = /^(.*) · (Spot|Futures)$/.exec(lines[0] ?? "");
  const move = /^ราคาตอนนี้ ([\d.,eE+-]+) · (Long|Short|ว่าง) → (Long|Short|ว่าง)$/.exec(lines[1] ?? "");
  if (!head || !first || !move) return null;
  const price = Number(move[1].replace(/,/g, ""));
  if (!(price > 0)) return null;
  const level = (tag: string) => {
    const m = new RegExp(`(?:^| · )${tag} ([\\d.,eE+-]+)`).exec(lines.slice(2).find((x) => /^(SL|TP|Trailing) /.test(x)) ?? "");
    const v = m ? Number(m[1].replace(/,/g, "")) : NaN;
    return v > 0 ? v : null;
  };
  const market: AlertMarket = first[2] === "Futures" ? "futures" : "spot";
  return { symbol: head[1], interval: head[2], name: first[1], market, from: SIDE_OF[move[2]], to: SIDE_OF[move[3]], price, sl: level("SL"), tp: level("TP"), htf: null };
}

/** Result of a position in % of its entry price (before fees) */
export function pnlPct(side: Side, entry: number, exit: number): number {
  if (!(entry > 0) || !(exit > 0)) return NaN;
  return ((side === "long" ? exit - entry : entry - exit) / entry) * 100;
}

export interface OpenedPosition {
  side: Side;
  price: number;
  /**
   * open      the server still follows the strategy and it still holds this position
   * closed    a later alert closed it
   * untracked the watch was removed or paused before an exit — nobody followed it to its end
   */
  status: "open" | "closed" | "untracked";
  /** Exit of a closed position; the latest price of an open one (null while unknown) */
  lastPrice: number | null;
  /** When it was closed (null unless closed) */
  exitTime: number | null;
  pnlPct: number | null;
}

export interface ClosedPosition {
  side: Side;
  /** null: the entry is not in the log (the position was already held when the watch started, or it is too old) */
  entryPrice: number | null;
  entryTime: number | null;
  pnlPct: number | null;
}

export interface HistoryTags {
  /** Indicator name */
  name: string;
  symbol: string;
  interval: string;
}

export interface HistoryRow {
  log: AlertLog;
  /** Strategy the row belongs to (null: test messages) */
  group: string | null;
  /** What the row can be filtered by (null: test messages) */
  tags: HistoryTags | null;
  sig: LogSignal | null;
  /** Position this alert opened */
  opened: OpenedPosition | null;
  /** Position this alert closed */
  closed: ClosedPosition | null;
}

export interface HistoryGroup {
  key: string;
  /** "BTCUSDT 1h" */
  pair: string;
  /** Indicator name */
  name: string;
  /** The server follows this strategy now */
  watch: Watch | null;
  count: number;
}

export interface History {
  /** Newest first, like the log */
  rows: HistoryRow[];
  /** Strategies that have rows, the ones still watched first */
  groups: HistoryGroup[];
}

export interface HistoryTotals {
  /** Positions that are open now and what they make at the latest price */
  open: number;
  openPct: number | null;
  /** Positions closed by an alert, with a known entry */
  closed: number;
  wins: number;
  /** Sum of their results (each position counted at the same size) */
  closedPct: number;
}

/** Does the watch still hold the position this alert opened? */
function stillHeld(w: Watch | undefined, side: Side, alertTime: number): boolean {
  const s = w?.state;
  if (!w || w.paused || !s?.primed || s.target !== side) return false;
  // A change after this alert means a newer position (its own alert is missing from the log)
  return s.changedAt === null || s.changedAt <= alertTime + 5 * 60_000;
}

/**
 * @param priceOf latest price of a watch's symbol (null while unknown) — for positions that are still open
 */
export function buildHistory(log: AlertLog[], watches: Watch[], priceOf: (w: Watch) => number | null): History {
  const byId = new Map(watches.map((w) => [w.id, w]));
  const rows: HistoryRow[] = log.map((l) => {
    const sig = signalOf(l);
    return { log: l, sig, group: l.watchId ?? (sig ? `${sig.symbol} ${sig.interval} ${sig.name}` : null), tags: null, opened: null, closed: null };
  });

  // Oldest → newest per strategy: every alert closes the position the alert before it opened
  const holding = new Map<string, HistoryRow>();
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (!r.sig || !r.group) continue;
    const { from, to, price } = r.sig;
    const prev = holding.get(r.group);
    if (from) {
      const entry = prev?.opened && prev.opened.side === from ? prev : null;
      const result = entry ? pnlPct(from, entry.opened!.price, price) : null;
      r.closed = { side: from, entryPrice: entry?.opened!.price ?? null, entryTime: entry?.log.time ?? null, pnlPct: result };
      if (entry) entry.opened = { ...entry.opened!, status: "closed", lastPrice: price, exitTime: r.log.time, pnlPct: result };
    }
    // Not closed by this alert (an entry right after an entry, or the other side): its exit was never logged
    if (prev?.opened?.status === "open") prev.opened = { ...prev.opened, status: "untracked" };
    if (to) {
      r.opened = { side: to, price, status: "open", lastPrice: null, exitTime: null, pnlPct: null };
      holding.set(r.group, r);
    } else {
      holding.delete(r.group);
    }
  }
  // What is left is the newest entry of each strategy — open only if the server still follows it
  for (const r of holding.values()) {
    const o = r.opened;
    if (!o || o.status !== "open") continue;
    const w = r.log.watchId ? byId.get(r.log.watchId) : undefined;
    if (!w || !stillHeld(w, o.side, r.log.time)) {
      r.opened = { ...o, status: "untracked" };
      continue;
    }
    const last = priceOf(w);
    r.opened = { ...o, lastPrice: last, pnlPct: last === null ? null : pnlPct(o.side, o.price, last) };
  }

  const groups = new Map<string, HistoryGroup>();
  for (const r of rows) {
    if (!r.group) continue;
    const g = groups.get(r.group);
    if (g) {
      g.count++;
      continue;
    }
    const w = r.log.watchId ? byId.get(r.log.watchId) ?? null : null;
    // A failure report has no signal data — its title still starts with the pair
    const pair = w ? `${w.preset.symbol} ${w.preset.interval}` : r.sig ? `${r.sig.symbol} ${r.sig.interval}` : r.log.title.split(" · ")[0];
    const name = r.sig?.name ?? w?.preset.indicatorName ?? r.log.body.split("\n")[0];
    groups.set(r.group, { key: r.group, pair, name, watch: w, count: 1 });
  }
  // A group may have started with a failure report: take the indicator name from any of its signals
  for (const r of rows) {
    const g = r.group ? groups.get(r.group) : null;
    if (g && r.sig) g.name = r.sig.name;
  }
  // Failure reports carry no signal data — they are filed under their strategy's coin and timeframe
  for (const r of rows) {
    const g = r.group ? groups.get(r.group) : null;
    if (!g) continue;
    const [symbol = "", interval = ""] = g.pair.split(" ");
    r.tags = { name: g.name, symbol: r.sig?.symbol ?? symbol, interval: r.sig?.interval ?? interval };
  }
  return { rows, groups: [...groups.values()].sort((a, b) => Number(!!b.watch) - Number(!!a.watch)) };
}

export function totalsOf(rows: HistoryRow[]): HistoryTotals {
  const t: HistoryTotals = { open: 0, openPct: null, closed: 0, wins: 0, closedPct: 0 };
  for (const r of rows) {
    if (r.opened?.status === "open") {
      t.open++;
      if (r.opened.pnlPct !== null) t.openPct = (t.openPct ?? 0) + r.opened.pnlPct;
    }
    if (r.closed && r.closed.pnlPct !== null) {
      t.closed++;
      t.closedPct += r.closed.pnlPct;
      if (r.closed.pnlPct > 0) t.wins++;
    }
  }
  return t;
}
