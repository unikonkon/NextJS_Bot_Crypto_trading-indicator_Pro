"use client";

/**
 * The Binance connection and the trading bot, kept above the pages (mounted once in the root layout).
 *
 * The bot runs in this browser tab, not on a server — it used to live inside /trading/Binance, so opening
 * any other page stopped it and dropped the API key. Held here, it keeps running while the user looks at
 * the chart, the lab or the alerts; it still stops when the app is closed or the phone locks.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { PRESETS_EVENT, PRESETS_KEY, loadPresets, removePreset as removeStoredPreset, type BotPreset } from "@/lib/trading/presets";
import { ApiError, api, hintFor, type Balance, type Creds } from "./api";
import { useBot, type Bot } from "./use-bot";
import { useBotAlerts, type BotAlerts } from "./use-bot-alerts";
import { BotToast } from "../ui/bot-toast";

export interface BotSession {
  bot: Bot;
  alerts: BotAlerts;
  /** Strategy presets sent from /klines */
  presets: BotPreset[];
  removePreset: (id: string) => void;
  /** API key — in memory only, gone when the app is closed or reloaded */
  creds: Creds | null;
  connecting: boolean;
  connectError: string | null;
  balances: Balance[];
  permissions: string[];
  refreshing: boolean;
  /** Resolves true once Binance accepted the key */
  connect: (apiKey: string, secretKey: string) => Promise<boolean>;
  disconnect: () => void;
  refreshBalances: () => Promise<void>;
}

const Ctx = createContext<BotSession | null>(null);

export function useBotSession(): BotSession {
  const v = useContext(Ctx);
  if (!v) throw new Error("useBotSession must be used inside <BotSessionProvider>");
  return v;
}

export function BotSessionProvider({ children }: { children: ReactNode }) {
  const [creds, setCreds] = useState<Creds | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [balances, setBalances] = useState<Balance[]>([]);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [presets, setPresets] = useState<BotPreset[]>([]);

  const bot = useBot({ creds, presets });
  const alerts = useBotAlerts(bot);

  useEffect(() => {
    const reload = () => setPresets(loadPresets());
    reload();
    // Another browser tab changed the list / a page of this tab did (send to bot, delete)
    const onStorage = (e: StorageEvent) => { if (e.key === PRESETS_KEY) reload(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener(PRESETS_EVENT, reload);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(PRESETS_EVENT, reload);
    };
  }, []);

  const connect = useCallback(async (apiKey: string, secretKey: string) => {
    setConnecting(true);
    setConnectError(null);
    try {
      const c = { apiKey, secretKey };
      const acc = await api.spotAccount(c);
      setCreds(c);
      setBalances(acc.balances ?? []);
      setPermissions(acc.permissions ?? []);
      return true;
    } catch (err) {
      const e = err instanceof ApiError ? err : new ApiError(String(err));
      const hint = hintFor(e.code);
      setConnectError(hint ? `${hint} (${e.message})` : e.message);
      return false;
    } finally {
      setConnecting(false);
    }
  }, []);

  const refreshBalances = useCallback(async () => {
    if (!creds) return;
    setRefreshing(true);
    try {
      const acc = await api.spotAccount(creds);
      setBalances(acc.balances ?? []);
    } catch {
      /* keep the last balances */
    } finally {
      setRefreshing(false);
    }
  }, [creds]);

  const { running, stop, setSettings } = bot;
  const presetId = bot.settings.presetId;

  const disconnect = useCallback(() => {
    if (running) stop("หยุดบอทเพราะยกเลิกการเชื่อมต่อ");
    setCreds(null);
    setBalances([]);
    setPermissions([]);
  }, [running, stop]);

  const removePreset = useCallback((id: string) => {
    setPresets(removeStoredPreset(id));
    if (presetId === id) setSettings({ presetId: null, coins: [] });
  }, [presetId, setSettings]);

  const value = useMemo<BotSession>(
    () => ({ bot, alerts, presets, removePreset, creds, connecting, connectError, balances, permissions, refreshing, connect, disconnect, refreshBalances }),
    [bot, alerts, presets, removePreset, creds, connecting, connectError, balances, permissions, refreshing, connect, disconnect, refreshBalances],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      <BotToast alerts={alerts} />
    </Ctx.Provider>
  );
}
