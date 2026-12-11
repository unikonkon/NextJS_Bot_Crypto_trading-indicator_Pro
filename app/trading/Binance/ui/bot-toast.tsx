"use client";

import { BellRinging, X } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import type { BotLog } from "../lib/use-bot";
import type { BotAlerts } from "../lib/use-bot-alerts";

export const LOG_STYLE: Record<BotLog["kind"], string> = {
  info: "text-muted-foreground",
  signal: "text-sky-600 dark:text-sky-400",
  open: "text-emerald-600 dark:text-emerald-400",
  close: "text-amber-600 dark:text-amber-400",
  warn: "text-amber-600 dark:text-amber-400",
  error: "text-red-600 dark:text-red-400",
};

/** Short banner for a bot event — shown on every page (the bot keeps running while other tabs are open) */
export function BotToast({ alerts }: { alerts: BotAlerts }) {
  const l = alerts.toast;
  if (!l) return null;
  return (
    <div role="status" className="fixed inset-x-3 bottom-[calc(var(--dock-top)+0.25rem)] z-50 mx-auto flex max-w-md items-start gap-2.5 rounded-xl border bg-popover px-3 py-2.5 shadow-lg transition-[bottom] duration-200 motion-reduce:transition-none lg:bottom-3">
      <BellRinging size={16} weight="fill" className={cn("mt-px shrink-0", LOG_STYLE[l.kind])} />
      <div className="min-w-0 flex-1 text-xs leading-relaxed">
        <p className={cn("font-semibold", LOG_STYLE[l.kind])}>{l.text}</p>
        {l.detail && <p className="text-muted-foreground">{l.detail}</p>}
      </div>
      <button type="button" onClick={alerts.dismissToast} aria-label="ปิดข้อความ" className="grid size-8 shrink-0 place-items-center text-muted-foreground hover:text-foreground"><X size={14} /></button>
    </div>
  );
}
