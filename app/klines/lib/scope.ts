import { sourceOf } from "@/lib/engine/registry";
import type { Category, IndicatorDef, Source } from "@/lib/engine/types";

/** A group of strategies to test together: everything, the favourites, one source set or one category */
export type RankScope = "all" | "fav" | Category | Source;

const SOURCE_SET = new Set<string>(["v1", "v2", "v3", "v4", "v5", "v6", "v7"]);

export const isSourceScope = (s: RankScope): s is Source => SOURCE_SET.has(s);

export function inScope(d: IndicatorDef, scope: RankScope, favorites: string[]): boolean {
  if (scope === "all") return true;
  if (scope === "fav") return favorites.includes(d.id);
  if (SOURCE_SET.has(scope)) return sourceOf(d) === scope;
  return d.category === scope;
}
