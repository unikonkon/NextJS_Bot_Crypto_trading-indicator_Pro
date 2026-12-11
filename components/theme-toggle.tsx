"use client";

import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";
import { Moon, Sun } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

const subscribeNever = () => () => undefined;

/**
 * Dark ⇄ light switch.
 * Icon button by default (page headers on phones); `withLabel` makes it a full-width row (desktop side menu).
 */
export function ThemeToggle({ withLabel, className }: { withLabel?: boolean; className?: string }) {
  const { theme, setTheme } = useTheme();
  // The stored theme is only known in the browser — render a neutral button until then
  const mounted = useSyncExternalStore(subscribeNever, () => true, () => false);

  const dark = theme === "dark";
  const next = dark ? "สลับเป็นโหมดสว่าง" : "สลับเป็นโหมดมืด";

  return (
    <button
      type="button"
      disabled={!mounted}
      onClick={() => setTheme(dark ? "light" : "dark")}
      title={mounted ? next : undefined}
      aria-label={mounted ? next : "สลับโหมดสี"}
      className={cn(
        "inline-flex shrink-0 items-center text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
        withLabel ? "h-11 w-full gap-2.5 px-3 text-sm" : "size-10 justify-center border bg-card",
        className,
      )}
    >
      {/* Same box before the theme is known, so nothing shifts on load */}
      {mounted ? (dark ? <Sun size={18} /> : <Moon size={18} />) : <span className="size-[18px]" />}
      {withLabel && <span>{mounted ? (dark ? "โหมดสว่าง" : "โหมดมืด") : "โหมดสี"}</span>}
    </button>
  );
}
