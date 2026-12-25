"use client";

import { useEffect, useState } from "react";
import { ArrowsLeftRight, ClockCounterClockwise, LinkBreak, LinkSimple, Robot, Wallet } from "@phosphor-icons/react";
import { PageHeader, headerAction } from "@/components/page-header";
import { cn } from "@/lib/utils";
import { useBotSession } from "./lib/bot-session";
import { pickPreset } from "./lib/use-bot";
import { ConnectPanel } from "./ui/connect-panel";
import { BotPanel } from "./ui/bot-panel";
import { WalletPanel } from "./ui/wallet-panel";
import { ManualOrder } from "./ui/manual-order";
import { OrdersPanel } from "./ui/orders-panel";
import { Notice } from "./ui/parts";

type Tab = "connect" | "bot" | "manual" | "wallet" | "orders";

const TABS: { id: Tab; label: string; icon: typeof Robot; needsKey: boolean }[] = [
  { id: "bot", label: "บอทอัตโนมัติ", icon: Robot, needsKey: false },
  { id: "manual", label: "ซื้อขายเอง", icon: ArrowsLeftRight, needsKey: true },
  { id: "wallet", label: "กระเป๋า", icon: Wallet, needsKey: true },
  { id: "orders", label: "คำสั่ง & ประวัติ", icon: ClockCounterClockwise, needsKey: true },
];

export default function BinanceTradingPage() {
  // The connection and the bot live in the session above the pages (bot-session.tsx) — they survive leaving this page
  const session = useBotSession();
  const { bot, alerts, presets, creds, balances, permissions } = session;
  const { setSettings, loaded: botLoaded } = bot;
  const [tab, setTab] = useState<Tab>("bot");

  // /trading/Binance?preset=<id> — opened from the "send to bot" button
  useEffect(() => {
    if (!botLoaded || bot.running) return;
    const id = new URLSearchParams(window.location.search).get("preset");
    const p = id ? presets.find((x) => x.id === id) : undefined;
    if (p) {
      setSettings(pickPreset(p));
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, [botLoaded, presets, setSettings, bot.running]);

  const connect = (apiKey: string, secretKey: string) => {
    void session.connect(apiKey, secretKey).then((ok) => { if (ok) setTab("bot"); });
  };
  const disconnect = () => {
    session.disconnect();
    setTab("bot");
  };

  const connected = !!creds;
  const activeTab: Tab = !connected && TABS.find((t) => t.id === tab)?.needsKey ? "connect" : tab;
  const usdt = parseFloat(balances.find((b) => b.asset === "USDT")?.free ?? "0");

  return (
    <div className="min-h-[calc(100dvh-var(--shell))] bg-background">
      <PageHeader
        className="max-w-6xl"
        title="บอทเทรด"
        sub={
          <span className="flex items-center gap-1.5">
            <span className={cn("size-2 shrink-0 rounded-full", connected ? "bg-up" : "bg-muted-foreground/40")} />
            <span className="truncate">
              Binance · {connected
                ? <>เชื่อมต่อแล้ว · <span className="tabular-nums">{usdt.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDT</span></>
                : "ยังไม่ได้เชื่อมต่อ"}
            </span>
          </span>
        }
      >
        {bot.running && (
          <button type="button" onClick={() => setTab("bot")}
            className={cn("flex h-8 shrink-0 items-center gap-1.5 px-2.5 text-[11px] font-bold", bot.settings.test ? "bg-sky-500/15 text-sky-600 dark:text-sky-400" : "bg-red-500 text-white")}>
            <span className="size-1.5 animate-pulse rounded-full bg-current" />
            <span className="max-[399px]:hidden">บอททำงาน · </span>{bot.settings.test ? "ทดสอบ" : "เงินจริง"}
          </button>
        )}
        {connected ? (
          <button type="button" onClick={disconnect} className={headerAction} aria-label="ยกเลิกการเชื่อมต่อ" title="ยกเลิกการเชื่อมต่อ Binance">
            <LinkBreak size={16} /><span className="hidden sm:inline">ยกเลิกการเชื่อมต่อ</span>
          </button>
        ) : (
          <button type="button" onClick={() => setTab("connect")}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 bg-primary px-3 text-xs font-semibold text-primary-foreground hover:bg-primary/90">
            <LinkSimple size={16} weight="bold" /> เชื่อมต่อ
          </button>
        )}
      </PageHeader>

      {/* Sections of this page */}
      <nav aria-label="ส่วนของหน้าบอท" className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 pt-3 [scrollbar-width:none]">
        {!connected && (
          <TabButton active={activeTab === "connect"} onClick={() => setTab("connect")} icon={LinkSimple} label="เชื่อมต่อ" />
        )}
        {TABS.map((t) => (
          <TabButton key={t.id} active={activeTab === t.id} onClick={() => setTab(t.id)} icon={t.icon} label={t.label}
            dim={t.needsKey && !connected} />
        ))}
      </nav>

      <main className="mx-auto max-w-6xl px-4 py-4">
        {activeTab === "connect" && (
          <div className="space-y-4">
            {TABS.find((t) => t.id === tab)?.needsKey && (
              <Notice tone="info" className="mx-auto max-w-4xl">หน้านี้ต้องเชื่อมต่อ API Key ก่อน</Notice>
            )}
            <ConnectPanel onConnect={connect} connecting={session.connecting} error={session.connectError} />
          </div>
        )}
        {activeTab === "bot" && (
          <BotPanel bot={bot} alerts={alerts} presets={presets} onRemovePreset={session.removePreset} connected={connected} onGoConnect={() => setTab("connect")} />
        )}
        {creds && activeTab === "manual" && <ManualOrder creds={creds} balances={balances} onDone={() => void session.refreshBalances()} />}
        {creds && activeTab === "wallet" && (
          <WalletPanel creds={creds} balances={balances} permissions={permissions} onRefresh={() => void session.refreshBalances()} refreshing={session.refreshing} />
        )}
        {creds && activeTab === "orders" && <OrdersPanel creds={creds} defaultSymbol={bot.viewing ?? "BTCUSDT"} />}
      </main>
    </div>
  );
}

function TabButton({ active, onClick, icon: Icon, label, dim }: {
  active: boolean; onClick: () => void; icon: typeof Robot; label: string; dim?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} aria-current={active ? "page" : undefined}
      className={cn(
        "flex h-10 shrink-0 items-center gap-1.5 px-3 text-xs transition-colors",
        active ? "bg-primary/15 font-semibold text-primary" : "font-medium text-muted-foreground hover:bg-muted hover:text-foreground",
        dim && !active && "opacity-60",
      )}>
      <Icon size={16} weight={active ? "fill" : "regular"} /> {label}
    </button>
  );
}
