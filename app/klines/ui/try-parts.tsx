import { cn } from "@/lib/utils";
import { toneClass } from "../lib/format";
import type { Preview } from "../lib/use-previews";
import { Sparkline } from "./equity-chart";

/** Short enough for a button on a phone: +2.8%, +137%, +1,204% */
export function shortPct(v: number): string {
  const a = Math.abs(v);
  const n = a >= 100 ? Math.round(a).toLocaleString("en-US") : a.toFixed(1);
  return `${v < 0 && n !== "0.0" ? "−" : v > 0 && n !== "0.0" ? "+" : ""}${n}%`;
}

/** Result on a button: total return over the deepest fall on the way */
export function PreviewNumbers({ p, className, detail, off }: { p: Preview | undefined; className?: string; detail?: boolean; off?: boolean }) {
  if (off) return <span className={cn("block text-[11px] text-muted-foreground", className)}>แตะเพื่อดู</span>;
  if (!p) {
    return (
      <span className={cn("block animate-pulse text-[13px] text-muted-foreground", className)} aria-label="กำลังคำนวณ">
        <span className="block font-bold">…</span><span className="block text-[11px]">&nbsp;</span>
      </span>
    );
  }
  if (p.error) return <span className={cn("block text-[11px] text-muted-foreground", className)} title={p.error}><span className="block text-[13px] font-bold">—</span>ทดสอบไม่ได้</span>;
  return (
    <span className={cn("block tabular-nums", className)}>
      <span className={cn("block text-[13px] font-bold leading-tight", p.ruined ? "text-down" : toneClass(p.ret))}>{p.ruined ? "เงินหมด" : shortPct(p.ret)}</span>
      <span className="block text-[11px] leading-tight text-muted-foreground">−{p.dd.toFixed(p.dd >= 99.95 ? 0 : 1)}%</span>
      {detail && <span className="block text-[11px] leading-tight text-muted-foreground">{p.trades.toLocaleString()} ไม้</span>}
    </span>
  );
}

/** How many of the 20 coins made money with this setup: a result on one coin alone says little */
export function CoinWins({ n, className }: { n: number | null; className?: string }) {
  if (n === null) return null;
  return <span className={cn("block text-[11px] leading-tight tabular-nums text-muted-foreground", className)}>กำไร <b className={n >= 11 ? "text-up" : n <= 9 ? "text-down" : "text-foreground"}>{n}</b>/20 เหรียญ</span>;
}

export function EquitySpark({ values }: { values?: number[] }) {
  return values && values.length > 1 ? <Sparkline values={values} width={72} height={28} /> : <span className="block h-7 w-[72px] shrink-0" />;
}
