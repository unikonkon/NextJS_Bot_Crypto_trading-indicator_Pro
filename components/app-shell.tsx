"use client";

/**
 * Navigation shared by every page, as one pill-shaped menu:
 *   phones    — floats at the bottom, icons only at thumb size, and shrinks while the page is scrolled down
 *   `lg` up   — part of a slim site header (logo · menu · status · theme), sized for a mouse
 * The room it takes is published as CSS variables (globals.css) for anything pinned to a screen edge.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { BellRinging, BookmarkSimple, ChartLineUp, CircleNotch, CurrencyCircleDollar, Flask, Robot, type Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { ThemeToggle } from "@/components/theme-toggle";
import { getLabServerState, getLabState, subscribeLab } from "@/app/klines/lab/lib/runner";
import { useBotSession } from "@/app/trading/Binance/lib/bot-session";

interface Tab {
  id: "chart" | "lab" | "bot" | "alerts" | "saved" | "forex";
  href: string;
  /** Shown from `lg` up */
  label: string;
  /** Full name — what a screen reader says for the icon-only menu on phones */
  long: string;
  icon: Icon;
  match: (path: string) => boolean;
}

const TABS: Tab[] = [
  { id: "chart", href: "/klines", label: "กราฟ", long: "กราฟ / Backtest", icon: ChartLineUp, match: (p) => p === "/klines" },
  { id: "lab", href: "/klines/lab", label: "ห้องทดสอบ", long: "ห้องทดสอบ", icon: Flask, match: (p) => p.startsWith("/klines/lab") },
  { id: "bot", href: "/trading/Binance", label: "บอท", long: "บอท Binance", icon: Robot, match: (p) => p.startsWith("/trading") },
  { id: "alerts", href: "/alerts", label: "แจ้งเตือน", long: "แจ้งเตือน", icon: BellRinging, match: (p) => p.startsWith("/alerts") },
  { id: "saved", href: "/saved", label: "บันทึก", long: "ที่บันทึกไว้", icon: BookmarkSimple, match: (p) => p.startsWith("/saved") },
  // Its own world (app/forex): other data, other costs, its own alerts
  { id: "forex", href: "/forex", label: "Forex", long: "Forex", icon: CurrencyCircleDollar, match: (p) => p.startsWith("/forex") },
];

/** Scroll this far before the direction counts — a resting thumb must not flip the menu */
const SCROLL_STEP = 8;
/** The menu stays full size this close to the top of the page */
const TOP_ZONE = 48;

/**
 * True after the page has been scrolled down, false again on the first scroll up.
 * Kept per path, so every page opens with the menu at full size.
 */
function useScrolledDown(path: string) {
  const [downOn, setDownOn] = useState<string | null>(null);
  useEffect(() => {
    let last = window.scrollY;
    const onScroll = () => {
      // iOS bounces past both ends of the page — count only the real range
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const y = Math.min(Math.max(window.scrollY, 0), max);
      const moved = y - last;
      if (Math.abs(moved) < SCROLL_STEP) return;
      last = y;
      setDownOn(moved > 0 && y > TOP_ZONE ? path : null);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [path]);
  return downOn === path;
}

export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname() ?? "";
  // Both keep going while other pages are open — show them on their tab
  const labRunning = useSyncExternalStore(subscribeLab, getLabState, getLabServerState).run?.status === "running";
  const { bot } = useBotSession();
  const botRunning = bot.running;

  const compact = useScrolledDown(path);
  // Things floating above the menu (toast, the lab's run bar) follow it through --dock-top
  useEffect(() => {
    const root = document.documentElement;
    if (compact) root.dataset.dock = "compact";
    else delete root.dataset.dock;
    return () => { delete root.dataset.dock; };
  }, [compact]);

  const mark = (t: Tab, active: boolean) => {
    if (t.id === "lab" && labRunning) return <CircleNotch className="animate-spin" />;
    return (
      <span className="relative">
        <t.icon weight={active ? "fill" : "regular"} />
        {t.id === "bot" && botRunning && (
          <span className={cn("absolute -right-1 -top-0.5 size-2 rounded-full bg-up ring-2", active ? "ring-primary" : "ring-muted")} />
        )}
      </span>
    );
  };

  return (
    <>
      {/* ═══ `lg` up: site header — logo, menu, then status and the theme switch at the far end ═══ */}
      <header className="sticky top-0 z-40 hidden h-[var(--topbar)] border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 lg:block">
        <div className="mx-auto flex h-full max-w-[1600px] items-center gap-6 px-4">
          <Link href="/klines" className="flex shrink-0 items-center gap-2 text-base font-bold tracking-tight">
            {/* eslint-disable-next-line @next/next/no-img-element -- tiny static SVG, no optimisation needed */}
            <img src="/icon.svg" alt="" width={22} height={22} className="size-[22px]" />
            indicators
          </Link>

          <nav aria-label="เมนูหลัก" className="flex items-center gap-0.5 rounded-full border bg-muted p-1">
            {TABS.map((t) => {
              const active = t.match(path);
              return (
                <Link key={t.id} href={t.href} aria-current={active ? "page" : undefined}
                  title={t.id === "lab" && labRunning ? "ห้องทดสอบกำลังรัน" : t.long}
                  className={cn(
                    "flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4",
                    active ? "bg-primary font-semibold text-primary-foreground" : "font-medium text-muted-foreground hover:bg-foreground/10 hover:text-foreground",
                  )}>
                  {mark(t, active)}
                  {t.label}
                </Link>
              );
            })}
          </nav>

          <div className="ml-auto flex min-w-0 items-center gap-2">
            {labRunning && !path.startsWith("/klines/lab") && (
              <Link href="/klines/lab" className="flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-muted px-3 text-xs font-medium text-muted-foreground hover:text-foreground">
                <CircleNotch size={12} className="animate-spin" /> ห้องทดสอบกำลังรัน
              </Link>
            )}
            {/* The bot page says this itself in its own header */}
            {botRunning && !path.startsWith("/trading") && (
              <Link href="/trading/Binance" title="ไปหน้าบอท"
                className={cn("flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-bold", bot.settings.test ? "bg-sky-500/15 text-sky-600 dark:text-sky-400" : "bg-red-500 text-white")}>
                <span className="size-1.5 animate-pulse rounded-full bg-current" />
                บอททำงาน · {bot.settings.test ? "ทดสอบ" : "เงินจริง"}
              </Link>
            )}
            <ThemeToggle className="size-9 rounded-full border-0 bg-transparent hover:bg-muted" />
          </div>
        </div>
      </header>

      <div className="pb-[var(--tabbar)]">{children}</div>

      {/* ═══ Phones: floating menu — full size at rest, smaller while reading down the page ═══ */}
      <nav aria-label="เมนูหลัก" data-compact={compact || undefined}
        className={cn(
          "group/dock fixed bottom-[var(--dock-gap)] left-1/2 z-40 flex -translate-x-1/2 items-center rounded-full border bg-muted shadow-[0_8px_24px_rgb(0_0_0/0.28)] dark:shadow-[0_8px_24px_rgb(0_0_0/0.5)] lg:hidden",
          // Six icons on a 360px phone: 6 × 48 + 5 × 4 + 12 = 320px
          "gap-1 p-1.5 transition-[gap,padding] duration-200 ease-out motion-reduce:transition-none",
          "data-[compact]:gap-0.5 data-[compact]:p-1",
        )}>
        {TABS.map((t) => {
          const active = t.match(path);
          return (
            <Link key={t.id} href={t.href} aria-current={active ? "page" : undefined}
              aria-label={t.id === "lab" && labRunning ? `${t.long} · กำลังรัน` : t.id === "bot" && botRunning ? `${t.long} · บอททำงาน` : t.long}
              className={cn(
                // The tap area stays 44px tall when the menu is small (the ::after reaches past the pill)
                "relative flex h-[3.25rem] w-12 items-center justify-center rounded-full after:absolute after:-inset-y-1.5 after:inset-x-0",
                "transition-[width,height,background-color,color] duration-200 ease-out motion-reduce:transition-none",
                "[&_svg]:size-[22px] [&_svg]:transition-[width,height] [&_svg]:duration-200 motion-reduce:[&_svg]:transition-none",
                "group-data-[compact]/dock:h-9 group-data-[compact]/dock:w-10 group-data-[compact]/dock:[&_svg]:size-[18px]",
                active ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-foreground/10",
              )}>
              {mark(t, active)}
            </Link>
          );
        })}
      </nav>
    </>
  );
}
