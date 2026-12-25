/**
 * One round of the scheduler: evaluate every watch whose candle has just closed and notify the changes.
 * A basket is evaluated coin by coin (see units); what its coins do in one round goes out as one notification.
 * Called every minute through /api/alerts/cron — most rounds find nothing due and end after one read.
 * Server only.
 */
import type { HoldNow } from "@/lib/btc-hold";
import { blankState, evaluateWatch, watchBlocker, type WatchEvent } from "./evaluate";
import { basketMessage, failureMessage, holdMessage, signalData, signalMessage, type AlertMessage } from "./message";
import { deliver } from "./notify";
import { K, appendLog, asStates, asWatches, kvGet, kvLock, kvSet, kvUnlock } from "./store";
import { NO_STATS, type AlertLog, type AlertWatch, type LogSignal, type WatchState } from "./types";
import { rootOf, unitsOf } from "./units";

/** A round stops starting new evaluations after this long (free schedulers give up on a call after ~30 s) */
const BUDGET_MS = 20_000;
/** A candle closing within this time is waited for instead of being left to the next round */
const SOON_MS = 6_000;
/** Pause after a candle close before asking the exchange for it */
const SETTLE_MS = 1_500;
/** Evaluated at the same time: most of an evaluation is waiting for the exchange, and 20 coins must fit in one round */
const AT_ONCE = 5;
/** Failures in a row before the user is told */
const FAILS_TO_REPORT = 5;

export interface TickResult {
  watches: number;
  /** Coins due (a single watch is one) */
  due: number;
  checked: number;
  events: number;
  /** Another round was still running */
  busy: boolean;
  ms: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

interface TickEvent { unit: AlertWatch; signal?: WatchEvent; crossed?: HoldNow; error?: string }

/** What one watch has to say after a round: a coin's own message, or one message for several coins of its basket */
function messageOf(watch: AlertWatch, events: TickEvent[]): AlertMessage {
  if (events[0].crossed) return holdMessage(events[0].unit, events[0].crossed);
  const signals = events.flatMap((e) => (e.signal ? [{ unit: e.unit, event: e.signal }] : []));
  if (events.length > 1) return basketMessage(watch, signals, events.flatMap((e) => (e.error ? [{ unit: e.unit, error: e.error }] : [])));
  return signals.length ? signalMessage(signals[0].unit, signals[0].event) : failureMessage(events[0].unit, events[0].error ?? "");
}

function isDue(s: WatchState | undefined, now: number): boolean {
  if (!s) return true;
  if (s.retryAt > now) return false;
  return !s.primed || now >= s.nextBarAt - SOON_MS;
}

/**
 * `only`: this watch alone (right after it was added). `force`: evaluate even when no candle has closed.
 */
export async function runTick(origin: string, opts: { only?: string; force?: boolean } = {}): Promise<TickResult> {
  const started = Date.now();
  const [w, s] = await kvGet([K.watches, K.state]);
  const watches = asWatches(w);
  const units = watches.flatMap(unitsOf);
  const pick = (states: Record<string, WatchState>) =>
    units.filter((x) => !x.paused && (!opts.only || rootOf(x.id) === opts.only) && (opts.force || isDue(states[x.id], Date.now())));
  const out: TickResult = { watches: watches.length, due: pick(asStates(s)).length, checked: 0, events: 0, busy: false, ms: 0 };
  const done = async () => {
    out.ms = Date.now() - started;
    if (!opts.only) await kvSet(K.tick, { at: started, ms: out.ms });
    return out;
  };
  if (!out.due) return done();
  if (!(await kvLock(55))) {
    out.busy = true;
    return done();
  }

  try {
    // Read again under the lock: the round before may have finished these watches a moment ago
    const states = asStates((await kvGet([K.state]))[0]);
    const events: TickEvent[] = [];
    const evaluate = async (watch: AlertWatch) => {
      const prev = states[watch.id] ?? null;
      try {
        const blocker = watchBlocker(watch);
        if (blocker) throw new Error(blocker);
        const wait = prev?.primed ? prev.nextBarAt + SETTLE_MS - Date.now() : 0;
        if (wait > 0 && wait <= SOON_MS + SETTLE_MS) await sleep(wait);
        let r = await evaluateWatch(watch, prev);
        // The candle has closed but the exchange does not list it yet
        for (let i = 0; i < 2 && r.pending && r.state.nextBarAt <= Date.now() + SETTLE_MS; i++) {
          await sleep(2000);
          r = await evaluateWatch(watch, prev);
        }
        states[watch.id] = r.state;
        out.checked++;
        if (r.event) events.push({ unit: watch, signal: r.event });
        if (r.crossed) events.push({ unit: watch, crossed: r.crossed });
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        const fails = (prev?.fails ?? 0) + 1;
        states[watch.id] = { ...(prev ?? blankState()), fails, error: text, checkedAt: Date.now(), retryAt: Date.now() + Math.min(15, fails) * 60_000 - 5_000 };
        if (fails === FAILS_TO_REPORT) events.push({ unit: watch, error: text });
      }
    };
    const queue = pick(states);
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
      // Coins left over when the time is up are still due in the next round
      for (let next = queue.shift(); next && Date.now() - started <= BUDGET_MS; next = queue.shift()) await evaluate(next);
    }));

    // A watch that was removed is forgotten. A paused one starts fresh when it comes back (nothing is
    // notified mid-move) but keeps its running result.
    for (const id of Object.keys(states)) {
      const w = units.find((x) => x.id === id);
      if (!w) delete states[id];
      else if (w.paused) states[id] = { ...blankState(), stats: states[id].stats ?? NO_STATS };
    }
    await kvSet(K.state, states);

    const logs: AlertLog[] = [];
    // In the order of the coins, not of the answers
    const order = new Map(units.map((u, i) => [u.id, i]));
    events.sort((a, b) => order.get(a.unit.id)! - order.get(b.unit.id)!);
    for (const watch of watches) {
      const mine = events.filter((e) => rootOf(e.unit.id) === watch.id);
      if (!mine.length) continue;
      const sent = await deliver(messageOf(watch, mine), origin);
      // The history keeps one entry per coin, so an entry finds its exit
      for (const e of mine) {
        if (e.crossed) {
          const msg = holdMessage(e.unit, e.crossed);
          logs.push({ id: uid(), time: Date.now(), kind: "signal", title: msg.title, body: msg.body, watchId: e.unit.id, above: e.crossed.above, sent });
          continue;
        }
        const msg = e.signal ? signalMessage(e.unit, e.signal) : failureMessage(e.unit, e.error ?? "");
        const signal: LogSignal | null = e.signal ? signalData(e.unit, e.signal) : null;
        logs.push({ id: uid(), time: Date.now(), kind: signal ? "signal" : "error", title: msg.title, body: msg.body, watchId: e.unit.id, ...(signal ? { signal } : {}), sent });
      }
    }
    await appendLog(logs);
    out.events = events.length;
  } finally {
    await kvUnlock();
  }
  return done();
}
