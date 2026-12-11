/**
 * One round of the scheduler: evaluate every watch whose candle has just closed and notify the changes.
 * Called every minute through /api/alerts/cron — most rounds find nothing due and end after one read.
 * Server only.
 */
import { blankState, evaluateWatch, watchBlocker } from "./evaluate";
import { failureMessage, signalData, signalMessage, type AlertMessage } from "./message";
import { deliver } from "./notify";
import { K, appendLog, asStates, asWatches, kvGet, kvLock, kvSet, kvUnlock } from "./store";
import { NO_STATS, type AlertLog, type AlertWatch, type LogSignal, type WatchState } from "./types";

/** A round stops starting new evaluations after this long (free schedulers give up on a call after ~30 s) */
const BUDGET_MS = 20_000;
/** A candle closing within this time is waited for instead of being left to the next round */
const SOON_MS = 6_000;
/** Pause after a candle close before asking the exchange for it */
const SETTLE_MS = 1_500;
/** Failures in a row before the user is told */
const FAILS_TO_REPORT = 5;

export interface TickResult {
  watches: number;
  due: number;
  checked: number;
  events: number;
  /** Another round was still running */
  busy: boolean;
  ms: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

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
  const pick = (states: Record<string, WatchState>) =>
    watches.filter((x) => !x.paused && (!opts.only || x.id === opts.only) && (opts.force || isDue(states[x.id], Date.now())));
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
    const events: { watch: AlertWatch; msg: AlertMessage; kind: AlertLog["kind"]; signal?: LogSignal }[] = [];
    for (const watch of pick(states)) {
      if (Date.now() - started > BUDGET_MS) break;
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
        if (r.event) events.push({ watch, msg: signalMessage(watch, r.event), kind: "signal", signal: signalData(watch, r.event) });
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        const fails = (prev?.fails ?? 0) + 1;
        states[watch.id] = { ...(prev ?? blankState()), fails, error: text, checkedAt: Date.now(), retryAt: Date.now() + Math.min(15, fails) * 60_000 - 5_000 };
        if (fails === FAILS_TO_REPORT) events.push({ watch, msg: failureMessage(watch, text), kind: "error" });
      }
    }

    // A watch that was removed is forgotten. A paused one starts fresh when it comes back (nothing is
    // notified mid-move) but keeps its running result.
    for (const id of Object.keys(states)) {
      const w = watches.find((x) => x.id === id);
      if (!w) delete states[id];
      else if (w.paused) states[id] = { ...blankState(), stats: states[id].stats ?? NO_STATS };
    }
    await kvSet(K.state, states);

    const logs: AlertLog[] = [];
    for (const e of events) {
      const sent = await deliver(e.msg, origin);
      logs.push({ id: uid(), time: Date.now(), kind: e.kind, title: e.msg.title, body: e.msg.body, watchId: e.watch.id, ...(e.signal ? { signal: e.signal } : {}), sent });
    }
    await appendLog(logs);
    out.events = events.length;
  } finally {
    await kvUnlock();
  }
  return done();
}
