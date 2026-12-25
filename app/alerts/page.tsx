"use client";

/**
 * Signal alerts — the server follows the chosen strategies and notifies this phone (Web Push) and Telegram
 * when one of them changes position, also while the app is closed. Nothing is traded from here.
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { CircleNotch, LockKey, XCircle } from "@phosphor-icons/react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readHold, type BtcHold } from "@/lib/btc-hold";
import { PRESETS_KEY, botPresetId, loadPresets, removePreset, type BotPreset } from "@/lib/trading/presets";
import { MAX_WATCH_COINS, type AlertMarket, type AlertsView, type Delivery, type ServerStatus } from "@/lib/alerts/types";
import { unitViews, type UnitView } from "@/lib/alerts/units";
import { Notice, Section } from "@/app/trading/Binance/ui/parts";
import {
  AlertsError, alertsCall, deviceLabel, fetchStatus, pushSupport, readKey, subscribePush, unsubscribePush, writeKey, type PushSupport,
} from "./lib/client";
import { useLivePrices, priceKey } from "./lib/prices";
import { ChannelsSection, type ChannelActions } from "./ui/channels";
import { HistorySection } from "./ui/history";
import { QuotaInfo } from "./ui/quota-info";
import { SchedulerStrip, SetupGuide, useNow } from "./ui/setup";
import { StorageInfo } from "./ui/storage-info";
import { WatchesSection } from "./ui/watches";

const REFRESH_MS = 30_000;
const TG_POLL_MS = 3_000;
/** The scheduler needs a few seconds after a candle close before the new state is stored */
const AFTER_CLOSE_MS = 8_000;

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

interface Boot {
  status: ServerStatus | null;
  statusError: string | null;
  origin: string;
  support: PushSupport;
  /** Opened as /alerts?preset=<id>&market=<spot|futures> from the backtest page or the bot */
  wantPreset: string | null;
  wantMarket: AlertMarket;
  /** Coins the bot trades with it, when they are not the preset's own (…&coins=BTCUSDT,ETHUSDT) */
  wantCoins: string[];
  /** Opened as /alerts?hold=<days>&coins=… from the "hold the set by BTC's line" page */
  wantHold: BtcHold | null;
}

function Unlock({ busy, error, onSubmit }: { busy: boolean; error: string | null; onSubmit: (password: string) => void }) {
  const [value, setValue] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim()) onSubmit(value.trim());
  };
  return (
    <Section title={<span className="flex items-center gap-1.5"><LockKey size={15} /> ใส่รหัสผ่าน</span>}
      desc="รหัสเดียวกับ ALERTS_PASSWORD ที่ตั้งไว้บน server — ใส่ครั้งเดียว เครื่องนี้จะจำไว้">
      <form onSubmit={submit} className="flex flex-wrap items-start gap-2">
        <Input type="password" autoComplete="current-password" value={value} onChange={(e) => setValue(e.target.value)}
          placeholder="รหัสผ่านแจ้งเตือน" aria-label="รหัสผ่านแจ้งเตือน" className="h-9 min-w-0 flex-1" />
        <Button type="submit" size="lg" disabled={busy || !value.trim()}>
          {busy && <CircleNotch size={14} className="animate-spin" />} เข้าใช้
        </Button>
        {error && <p className="flex w-full items-center gap-1 text-[11px] text-down"><XCircle size={13} weight="fill" /> {error}</p>}
      </form>
    </Section>
  );
}

export default function AlertsPage() {
  const now = useNow();
  const [boot, setBoot] = useState<Boot | null>(null);
  /** null = not read yet · "" = no password on this device */
  const [key, setKey] = useState<string | null>(null);
  const [view, setView] = useState<AlertsView | null>(null);
  const [presets, setPresets] = useState<BotPreset[]>([]);
  const [botPreset, setBotPreset] = useState<string | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tgLink, setTgLink] = useState<{ url: string } | null>(null);
  const [testResult, setTestResult] = useState<Delivery | null>(null);

  // ─── Start: what the server has, what this device has ─────
  useEffect(() => {
    let alive = true;
    void (async () => {
      const stored = readKey();
      const q = new URLSearchParams(window.location.search);
      let status: ServerStatus | null = null;
      let statusError: string | null = null;
      try {
        status = await fetchStatus();
      } catch (err) {
        statusError = errText(err);
      }
      let first: AlertsView | null = null;
      let rejected = false;
      if (stored && status?.password && status.storage) {
        try {
          first = (await alertsCall(stored, "view")).view;
        } catch (err) {
          if (err instanceof AlertsError && err.status === 401) rejected = true;
          else statusError = errText(err);
        }
      }
      if (!alive) return;
      if (rejected) writeKey(null);
      setBoot({
        status, statusError, origin: window.location.origin, support: pushSupport(),
        wantPreset: q.get("preset"), wantMarket: q.get("market") === "futures" ? "futures" : "spot",
        wantCoins: (q.get("coins") ?? "").split(",").filter((c) => /^[A-Z0-9]{5,20}$/.test(c)).slice(0, MAX_WATCH_COINS),
        wantHold: q.has("hold") ? readHold(q.get("hold"), (q.get("coins") ?? "").split(","), MAX_WATCH_COINS) : null,
      });
      setPresets(loadPresets());
      setBotPreset(botPresetId());
      setPermission("Notification" in window ? Notification.permission : null);
      setKey(rejected ? "" : stored);
      setView(first);
      if (rejected) setError("รหัสผ่านที่เครื่องนี้จำไว้ใช้ไม่ได้แล้ว — ใส่ใหม่");
    })();
    // Strategies sent from a backtest tab that is open at the same time
    const onStorage = (e: StorageEvent) => {
      if (e.key === PRESETS_KEY) setPresets(loadPresets());
      else setBotPreset(botPresetId());
    };
    window.addEventListener("storage", onStorage);
    return () => {
      alive = false;
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  /** One call to the server; the answer always carries the fresh page */
  const run = useCallback(async <T,>(id: string, action: string, body?: Record<string, unknown>, withKey?: string): Promise<(T & { view: AlertsView }) | null> => {
    const k = withKey ?? key;
    if (!k) return null;
    setBusy(id);
    setError(null);
    try {
      const r = await alertsCall<T>(k, action, body);
      setView(r.view);
      return r;
    } catch (err) {
      if (err instanceof AlertsError && err.status === 401) {
        writeKey(null);
        setKey("");
        setView(null);
        setError("รหัสผ่านไม่ถูกต้อง");
      } else {
        setError(errText(err));
      }
      return null;
    } finally {
      setBusy(null);
    }
  }, [key]);

  const unlock = async (password: string) => {
    const r = await run("unlock", "view", undefined, password);
    if (r) {
      writeKey(password);
      setKey(password);
    }
  };

  // ─── Keep the page fresh while it is on screen ────────────
  const ready = !!view && !!key;
  const refresh = useCallback(() => {
    if (!key || document.visibilityState !== "visible") return;
    void alertsCall(key, "view").then((r) => setView(r.view)).catch(() => undefined);
  }, [key]);
  useEffect(() => {
    if (!ready) return;
    const t = setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [ready, refresh]);

  /** Every followed coin on its own — a basket opened up */
  const units = useMemo(() => view?.watches.flatMap(unitViews) ?? [], [view]);

  // …and right after the next candle of a watch has closed and the server has looked at it
  const nextClose = units.reduce((min, w) => (!w.paused && w.state?.primed ? Math.min(min, w.state.nextBarAt) : min), Infinity);
  useEffect(() => {
    if (!ready || !Number.isFinite(nextClose)) return;
    const t = setTimeout(refresh, Math.max(1500, nextClose + AFTER_CLOSE_MS - Date.now()));
    return () => clearTimeout(t);
  }, [ready, nextClose, refresh]);

  // ─── Telegram: wait for "/start <code>" ───────────────────
  const linking = !!tgLink;
  useEffect(() => {
    if (!linking || !key) return;
    const t = setInterval(() => {
      void alertsCall<{ linked: boolean; expired?: boolean }>(key, "tg-check").then((r) => {
        setView(r.view);
        if (r.linked || r.expired) setTgLink(null);
      }).catch(() => undefined);
    }, TG_POLL_MS);
    return () => clearInterval(t);
  }, [linking, key]);

  // ─── Latest prices of what the watched strategies hold (for "how is this position doing") ───
  const priceKeys = useMemo(
    () => units.filter((w) => !w.paused && w.state?.primed && w.state.target).map((w) => priceKey(w.market, w.preset.symbol)),
    [units],
  );
  const prices = useLivePrices(priceKeys);
  /** Live price when there is one, else the last close the server evaluated */
  const priceOf = useCallback(
    (w: UnitView) => prices[priceKey(w.market, w.preset.symbol)] ?? w.state?.lastClose ?? null,
    [prices],
  );

  const status = boot?.status ?? null;
  // The history pairs entries with exits per coin
  const unitView = useMemo(() => (view ? { ...view, watches: units } : null), [view, units]);
  // Opened from the bot: the strategy with the coins the bot trades, not the ones it was tested on
  const shown = useMemo(() => presets.map((p) => (boot?.wantCoins.length && p.id === boot.wantPreset
    ? { ...p, symbol: boot.wantCoins[0], coins: boot.wantCoins.length > 1 ? boot.wantCoins : undefined } : p)), [presets, boot]);

  const channelActions: ChannelActions = {
    // The permission prompt must start inside the tap itself (iOS), so nothing is awaited before it
    enablePush: () => {
      if (!status?.vapidPublicKey || !key) return;
      setBusy("push");
      setError(null);
      void subscribePush(status.vapidPublicKey)
        .then((sub) => alertsCall(key, "push-subscribe", { subscription: sub.toJSON(), label: deviceLabel() }))
        .then((r) => setView(r.view))
        .catch((err) => setError(errText(err)))
        .finally(() => {
          setPermission("Notification" in window ? Notification.permission : null);
          setBusy(null);
        });
    },
    disablePush: () => {
      // The server forgets this device first (it is recognised by its current subscription)
      void run("push", "push-remove").then((r) => { if (r) void unsubscribePush().catch(() => undefined); });
    },
    removeDevice: (id) => void run("push", "push-remove", { id }),
    testDevice: () => void run<{ sent: Delivery }>("test-device", "test", { deviceOnly: true }).then((r) => r && setTestResult(r.sent)),
    testAll: () => void run<{ sent: Delivery }>("test", "test").then((r) => r && setTestResult(r.sent)),
    linkTelegram: () => void run<{ url: string }>("tg", "tg-start").then((r) => r && setTgLink({ url: r.url })),
    checkTelegram: () => void run<{ linked: boolean }>("tg-check", "tg-check").then((r) => { if (r?.linked) setTgLink(null); }),
    cancelTelegram: () => setTgLink(null),
    removeChat: (id) => void run("tg", "tg-remove", { id }),
  };

  const locked = !!boot && key === "";
  const canUse = !!status?.password && !!status.storage;

  return (
    <div className="min-h-[calc(100dvh-var(--shell))] bg-background text-foreground">
      <PageHeader
        className="max-w-3xl"
        title="แจ้งเตือนสัญญาณ"
        sub={view ? `server เฝ้าอยู่ ${view.watches.length} กลยุทธ์${units.length > view.watches.length ? ` ${units.length} เหรียญ` : ""} · แจ้งแม้ปิดแอป` : "server เฝ้ากลยุทธ์แล้วแจ้งเข้าเครื่อง / Telegram"}
      />

      <main className="mx-auto max-w-3xl space-y-4 px-3 py-4 lg:px-4">
        <p className="text-xs leading-relaxed text-muted-foreground">
          server จะเฝ้ากลยุทธ์ที่เลือกไว้ แล้วแจ้งเมื่อถึงจังหวะเข้า / ปิด <b className="text-foreground">แม้ปิดแอปหรือล็อกจออยู่</b>
          {" "}· หน้านี้ไม่ส่งคำสั่งซื้อขายและไม่ใช้ API Key — ได้แจ้งเตือนแล้วเข้ามาเทรดเองที่แท็บ “บอท”
        </p>

        {!boot ? (
          <div className="flex items-center gap-2 border px-3 py-6 text-xs text-muted-foreground"><CircleNotch size={14} className="animate-spin" /> กำลังโหลด…</div>
        ) : (
          <>
            {boot.statusError && <Notice tone="danger" title="ติดต่อ server ไม่ได้">{boot.statusError}</Notice>}
            {error && !locked && <Notice tone="danger">{error}</Notice>}

            {status && !canUse && (
              <Notice tone="warn" title="server ยังตั้งค่าไม่ครบ">ต้องตั้งที่เก็บข้อมูลและรหัสผ่านก่อน จึงจะเริ่มใช้ได้ — ทำตาม “ตั้งค่า server” ด้านล่าง</Notice>
            )}

            {status && canUse && locked && <Unlock busy={busy === "unlock"} error={error} onSubmit={(p) => void unlock(p)} />}

            {status && view && (
              <>
                <SchedulerStrip tick={view.tick} now={now} busy={busy === "check"} onCheck={() => void run("check", "check-now")} />
                <ChannelsSection status={status} view={view} support={boot.support} permission={permission} busy={busy}
                  tgLink={tgLink} testResult={testResult} act={channelActions} />
                <WatchesSection view={view} presets={shown} botPreset={botPreset} now={now} busy={busy} initialMarket={boot.wantMarket} highlight={boot.wantPreset} hold={boot.wantHold}
                  onAddHold={(btcHold) => void run("add:hold", "watch-add", { btcHold })}
                  onAdd={(p, market) => void run(`add:${p.id}`, "watch-add", { preset: p, market })}
                  onDeletePreset={(id) => setPresets(removePreset(id))}
                  onPause={(id, paused) => void run(`pause:${id}`, "watch-pause", { id, paused })}
                  onRemove={(id) => void run(`rm:${id}`, "watch-remove", { id })}
                  onRemoveCoin={(id, symbol) => void run(`coin:${id}`, "watch-coin-remove", { id, symbol })} priceOf={priceOf} />
                <HistorySection view={unitView!} priceOf={priceOf} now={now} />
              </>
            )}

            {status && canUse && <StorageInfo storage={status.storage} />}

            {view && <QuotaInfo watches={view.watches} />}

            {status && <SetupGuide status={status} hasTick={view ? !!view.tick : null} origin={boot.origin} />}

            {view && (
              <p className="text-center text-[10px] text-muted-foreground">
                <button type="button" className="underline underline-offset-2 hover:text-foreground"
                  onClick={() => { writeKey(null); setKey(""); setView(null); setTgLink(null); }}>
                  ให้เครื่องนี้ลืมรหัสผ่าน
                </button>
              </p>
            )}
          </>
        )}
      </main>
    </div>
  );
}
