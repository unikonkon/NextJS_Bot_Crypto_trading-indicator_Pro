import { cn } from "@/lib/utils";
import type { IconMark, TradeStyle } from "../lib/styles";

const MARK: Record<Exclude<IconMark, "dot">, string> = {
  p: "fill-none stroke-foreground [stroke-width:1.6]",
  a: "fill-none stroke-warn [stroke-width:1.8]",
  g: "fill-none stroke-up [stroke-width:2]",
  r: "fill-none stroke-down [stroke-width:2]",
  d: "fill-none stroke-muted-foreground [stroke-dasharray:3_2.5] [stroke-width:1.2]",
  s: "fill-none stroke-muted-foreground [stroke-width:1.4]",
  G: "fill-up",
  R: "fill-down",
  A: "fill-primary/15",
  S: "fill-muted-foreground/40",
};

/** The style as a small drawing: price, its lines, and a ring where it enters */
export function StyleIcon({ style, className }: { style: TradeStyle; className?: string }) {
  return (
    <svg viewBox="0 0 64 36" aria-hidden className={cn("shrink-0", className)} strokeLinecap="round" strokeLinejoin="round">
      {style.icon.map(([mark, d], i) => {
        if (mark !== "dot") return <path key={i} d={d} className={MARK[mark]} />;
        const [cx, cy] = d.split(" ");
        return <circle key={i} cx={cx} cy={cy} r="3.4" className="fill-background stroke-primary [stroke-width:1.8]" />;
      })}
    </svg>
  );
}
