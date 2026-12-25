"use client";

import { createContext, useContext } from "react";
import { CaretDown, Warning } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { STOP_CAUTION, TUNE_CAUTION } from "@/lib/engine/labels";
import { getIndicator } from "@/lib/engine/registry";
import { HTF_LABELS, type HtfInterval } from "@/lib/engine/types";
import { fmtPct } from "../../lib/format";

export const fmtCompact = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : Math.round(n).toLocaleString());

export function fmtDur(sec: number): string {
  if (sec < 50) return `${Math.max(5, Math.round(sec / 5) * 5)} วินาที`;
  if (sec < 3600) return `${Math.round(sec / 60)} นาที`;
  return `${Math.floor(sec / 3600)} ชม. ${Math.round((sec % 3600) / 60)} นาที`;
}

export const nameOf = (id: string) => getIndicator(id)?.name ?? id;

/** Words of the result views that depend on the market — the Forex lab says "คู่เงิน" and writes EUR/USD */
export interface LabWords {
  /** What one traded thing is called: "เหรียญ" */
  unit: string;
  /** How a dataset's symbol is shown: BTCUSDT → BTC */
  symbol: (symbol: string) => string;
  /** What our own tests said about tuning and about stops — measured on coins, so another market leaves it out */
  cautions?: { tune: string; stops: string };
}
const CRYPTO_WORDS: LabWords = { unit: "เหรียญ", symbol: (s) => s.replace(/USDT$/, ""), cautions: { tune: TUNE_CAUTION, stops: STOP_CAUTION } };
const WordsContext = createContext<LabWords>(CRYPTO_WORDS);
/** Wrap the result views to change those words (without it they are the crypto lab's) */
export const LabWordsProvider = WordsContext.Provider;
export const useLabWords = () => useContext(WordsContext);

/** "cci@3d" → "CCI Reversal 3D" */
export function filterLabel(f: string): string {
  const [id, tf] = f.split("@");
  return `${nameOf(id)} ${HTF_LABELS[tf as HtfInterval] ?? tf}`;
}

export function Chip({ on, onClick, children, dashed, disabled, title }: {
  on?: boolean; onClick: () => void; children: React.ReactNode; dashed?: boolean; disabled?: boolean; title?: string;
}) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} disabled={disabled} title={title}
      className={cn("inline-flex h-8 shrink-0 items-center gap-1 border px-2.5 text-[11px] font-medium tabular-nums transition-colors disabled:opacity-40", dashed && "border-dashed",
        on ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
      {children}
    </button>
  );
}

/** A plain warning next to the settings it is about */
export function Caution({ children, className }: { children: React.ReactNode; className?: string }) {
  return <p className={cn("flex gap-1.5 text-[11px] leading-snug text-warn", className)}><Warning size={13} className="mt-px shrink-0" /><span>{children}</span></p>;
}

/** One numbered step of the plan: its summary is always visible, the controls open below */
export function Step({ n, title, summary, open, onToggle, optional, children }: {
  n: number; title: string; summary: React.ReactNode; open: boolean; onToggle: () => void; optional?: boolean; children: React.ReactNode;
}) {
  return (
    <section className={cn("border bg-card", open && "border-primary/50")}>
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left hover:bg-muted/40">
        <span className="mt-px grid size-6 shrink-0 place-items-center rounded-md bg-primary text-[11px] font-bold text-primary-foreground">{n}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-semibold">{title}{optional && <span className="ml-1.5 font-normal text-muted-foreground">ไม่บังคับ</span>}</span>
          <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{summary}</span>
        </span>
        <CaretDown size={13} className={cn("mt-1 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {open && <div className="space-y-3 border-t px-3 py-3">{children}</div>}
    </section>
  );
}

export const Label = ({ children }: { children: React.ReactNode }) => <p className="text-[11px] font-medium">{children}</p>;

export type HeatCell = { ret: number; note?: string } | { wait: string } | null;

/** Rows × timeframes grid colored by return */
export function Heat({ rows, cols, cell, picked, onPick }: {
  rows: string[]; cols: string[];
  cell: (row: string, col: string) => HeatCell;
  /** `${row}|${col}` of the highlighted cell */
  picked?: string | null;
  onPick?: (row: string, col: string) => void;
}) {
  const w = useLabWords();
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-px text-[11px] tabular-nums">
        <thead>
          <tr>
            <th className="sticky left-0 z-[1] bg-card px-1.5 text-left text-[10px] font-medium text-muted-foreground">{w.unit} \ TF</th>
            {cols.map((c) => <th key={c} className="min-w-[68px] px-1 pb-1 text-center text-[10px] font-medium text-muted-foreground">{c || "—"}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r}>
              <th className="sticky left-0 z-[1] max-w-[110px] truncate bg-card px-1.5 text-left font-semibold">{r}</th>
              {cols.map((c) => {
                const v = cell(r, c);
                if (!v || "wait" in v) {
                  return <td key={c} className="h-11 bg-muted/40 px-1 text-center text-[10px] text-muted-foreground">{v ? v.wait : ""}</td>;
                }
                const a = Math.min(0.55, 0.08 + Math.abs(v.ret) / 220);
                return (
                  <td key={c} className="p-0">
                    <button type="button" onClick={() => onPick?.(r, c)} title={v.note}
                      style={{ backgroundColor: v.ret >= 0 ? `rgba(16,185,129,${a})` : `rgba(239,68,68,${a})` }}
                      className={cn("flex h-11 w-full flex-col items-center justify-center px-1 leading-tight outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        picked === `${r}|${c}` && "ring-2 ring-inset ring-foreground")}>
                      <span className="font-semibold">{fmtPct(v.ret, Math.abs(v.ret) < 10 ? 1 : 0)}</span>
                      {v.note && <span className="max-w-[84px] truncate text-[9px] opacity-80">{v.note}</span>}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
