"use client";

import { useEffect, useState } from "react";
import type { AlertMarket } from "@/lib/alerts/types";

const REFRESH_MS = 20_000;

/** "spot:BTCUSDT" */
export const priceKey = (market: AlertMarket, symbol: string) => `${market}:${symbol}`;

/**
 * Latest prices for the positions shown on the alerts page, refreshed while the page is on screen.
 * `keys`: priceKey() values — pass a stable list (it is compared by content).
 * A symbol that cannot be read is simply missing from the result; the page then falls back to the last close the server saw.
 */
export function useLivePrices(keys: string[]): Record<string, number> {
  const [prices, setPrices] = useState<Record<string, number>>({});
  const want = [...new Set(keys)].sort().join(",");

  useEffect(() => {
    if (!want) return;
    let alive = true;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      for (const key of want.split(",")) {
        const [market, symbol] = key.split(":");
        void fetch(`/api/binance/price?symbol=${encodeURIComponent(symbol)}${market === "futures" ? "&market=futures" : ""}`, { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .then((d: { price?: string } | null) => {
            const p = Number(d?.price);
            if (alive && p > 0) setPrices((cur) => (cur[key] === p ? cur : { ...cur, [key]: p }));
          })
          .catch(() => undefined);
      }
    };
    load();
    const t = setInterval(load, REFRESH_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", load);
    };
  }, [want]);

  return prices;
}
