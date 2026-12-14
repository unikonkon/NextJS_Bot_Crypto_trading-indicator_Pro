/**
 * Open the Forex chart page on a given setup from another page (a row of the Forex test lab, a forex entry of
 * /saved). The chart page remembers its state in localStorage and reads it when it opens, so the setup is
 * written there just before navigating to /forex.
 */
import { normalizeHtf } from "@/lib/engine/htf";
import type { BacktestConfig, Params } from "@/lib/engine/types";
import { isFxTf } from "@/lib/forex/bars";
import { fxPair } from "@/lib/forex/pairs";

export interface FxOpen {
  /** Pair id, e.g. EURUSD */
  pair: string;
  tf: string;
  indicatorId: string;
  params: Params;
  /** Trade settings; its `htf` carries the trend filter with the filter indicator's own settings */
  config: BacktestConfig;
  /** The period to show (`end` null = up to now); left out = what the chart shows now */
  range?: { start: number; end: number | null };
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** false: the setup is not a forex one, or the storage is blocked — nothing was changed */
export function openOnForex(o: FxOpen): boolean {
  if (!fxPair(o.pair) || !isFxTf(o.tf)) return false;
  try {
    const htf = normalizeHtf(o.config.htf);
    const params = { ...read<Record<string, Params>>("fx.params", {}), [o.indicatorId]: o.params };
    const set = (key: string, value: unknown) => window.localStorage.setItem(key, JSON.stringify(value));
    set("fx.pair", o.pair);
    set("fx.tf", o.tf);
    set("fx.strategy", o.indicatorId);
    set("fx.params", params);
    // The spread stays what the chart page has for the pair: its fee is worked out there
    set("fx.config", { ...o.config, htf });
    if (o.range) set("fx.range", o.range);
    return true;
  } catch {
    return false;
  }
}
