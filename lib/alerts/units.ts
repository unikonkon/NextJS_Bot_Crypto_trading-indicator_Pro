/**
 * A watch follows one coin, or a whole basket set up in one go. Everything that looks at candles, state or history
 * works on "units" — one coin of one watch — so a basket behaves exactly like that many single watches.
 * Pure — used by the server and the /alerts page.
 */
import type { BotPreset } from "@/lib/trading/presets";
import type { AlertsView, AlertWatch, WatchState } from "./types";

/** Coins of a watch */
export const coinsOf = (w: Pick<AlertWatch, "preset" | "coins">): string[] => (w.coins?.length ? w.coins : [w.preset.symbol]);

/** Coins a tested strategy came with: more than one makes a basket */
export const basketOf = (p: Pick<BotPreset, "coins">): string[] => (p.coins && p.coins.length > 1 ? p.coins : []);

/** The watch a unit belongs to (ids of watches have no ":") */
export const rootOf = (unitId: string): string => unitId.split(":")[0];

/** One entry per coin. A single watch is its own unit under its own id, so states stored before baskets keep working */
export function unitsOf(w: AlertWatch): AlertWatch[] {
  if (!w.coins?.length) return [w];
  const { coins, ...rest } = w;
  return coins.map((symbol) => ({ ...rest, id: `${w.id}:${symbol}`, preset: { ...w.preset, symbol } }));
}

export type UnitView = AlertWatch & { state: WatchState | null };

/** The page's watches as units with their states */
export function unitViews(w: AlertsView["watches"][number]): UnitView[] {
  if (!w.coins?.length) return [w];
  return unitsOf(w).map((u) => ({ ...u, state: w.coinStates?.[u.preset.symbol] ?? null }));
}

/** Same coins in any order */
export const sameCoins = (a: string[], b: string[]): boolean => a.length === b.length && [...a].sort().join() === [...b].sort().join();
