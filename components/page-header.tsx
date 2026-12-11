import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ThemeToggle } from "@/components/theme-toggle";

/**
 * Title bar of a page. Moving between pages is the app shell's job (floating menu / top menu bar),
 * so this only says where you are, shows the page's status and carries its own actions.
 * Pinned to the top on phones; from `lg` up the menu bar is pinned instead and this scrolls with the page.
 * The theme switch sits here on phones; from `lg` up it is in the menu bar.
 */
export function PageHeader({ title, sub, back, children, className }: {
  title: ReactNode;
  /** One short line under the title — status, counts */
  sub?: ReactNode;
  /** Link back to the parent page, for a page that is not a tab itself */
  back?: ReactNode;
  /** Actions on the right */
  children?: ReactNode;
  /** Width of the page's content column, e.g. "max-w-3xl" */
  className?: string;
}) {
  return (
    <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 lg:static lg:border-b-0 lg:backdrop-blur-none">
      <div className={cn("mx-auto flex min-h-16 items-center gap-3 px-4 py-2 lg:min-h-0 lg:pb-0 lg:pt-4", className)}>
        {back}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-bold leading-tight tracking-tight">{title}</h1>
          {sub && <div className="truncate text-xs leading-snug text-muted-foreground">{sub}</div>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {children}
          <ThemeToggle className="lg:hidden" />
        </div>
      </div>
    </header>
  );
}

/** Class for an action in a page header: 40px tall, icon + optional text */
export const headerAction =
  "inline-flex h-10 shrink-0 items-center justify-center gap-1.5 border bg-card px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground";
