"use client";

import { useMemo, useState } from "react";
import { Check, MagnifyingGlass } from "@phosphor-icons/react";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { sourceOf } from "@/lib/engine/registry";
import { CATEGORY_LABELS, type Category } from "@/lib/engine/types";
import { FX_NEEDS_VOLUME, fxIndicators } from "@/lib/forex/indicators";
import { FX_GROUP_LABELS, FX_PAIRS, type FxGroup } from "@/lib/forex/pairs";
import { SourceBadge } from "@/app/klines/ui/indicator-picker";

const GROUPS: FxGroup[] = ["major", "cross", "metal"];

export function PairSheet({ open, onClose, selected, onPick }: { open: boolean; onClose: () => void; selected: string; onPick: (id: string) => void }) {
  return (
    <Sheet open={open} onClose={onClose} title="เลือกคู่เงิน" description="ต้นทุนเริ่มต้นเป็นค่าประมาณของบัญชีทั่วไป แก้ได้ในตั้งค่ากลยุทธ์">
      <div className="space-y-4 p-4">
        {GROUPS.map((g) => (
          <section key={g} className="space-y-1.5">
            <h3 className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{FX_GROUP_LABELS[g]}</h3>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {FX_PAIRS.filter((p) => p.group === g).map((p) => {
                const active = p.id === selected;
                return (
                  <button key={p.id} type="button" onClick={() => { onPick(p.id); onClose(); }} aria-pressed={active}
                    className={cn("flex items-center justify-between gap-2 rounded-md border px-3 py-2.5 text-left transition-colors", active ? "border-primary bg-primary/10" : "hover:bg-muted/50")}>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold">{p.symbol}</span>
                      <span className="block text-[10px] leading-snug text-muted-foreground">1 pip = {p.pip}</span>
                      <span className="block text-[10px] leading-snug text-muted-foreground">ต้นทุน ~{p.spread} pip</span>
                    </span>
                    {active && <Check size={14} weight="bold" className="shrink-0 text-primary" />}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </Sheet>
  );
}

type Filter = "all" | Category;

/**
 * Indicators that work on forex candles (the ones that need volume are left out and counted).
 * `selected`: one id, or — to pick several — the list of ids; the sheet then stays open and `onPick` toggles.
 */
export function FxIndicatorSheet({ open, onClose, selected, onPick, title = "เลือก indicator" }: {
  open: boolean; onClose: () => void; selected: string | string[]; onPick: (id: string) => void; title?: string;
}) {
  const multi = Array.isArray(selected);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const all = useMemo(() => fxIndicators(), []);
  const categories = useMemo(() => [...new Set(all.map((d) => d.category))], [all]);
  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((d) => (filter === "all" || d.category === filter)
      && (!q || `${d.name} ${d.id} ${d.longRule ?? ""} ${d.shortRule ?? ""} ${d.description ?? ""}`.toLowerCase().includes(q)));
  }, [all, query, filter]);

  return (
    <Sheet open={open} onClose={onClose} title={title}
      description={`${multi ? `เลือกแล้ว ${selected.length} · ` : ""}${all.length} ตัวที่ใช้กับ forex ได้ · อีก ${FX_NEEDS_VOLUME.size} ตัวต้องใช้ volume ซึ่งตลาด forex ไม่มี จึงไม่แสดง`}>
      <div className="space-y-3 p-4">
        <label className="flex h-10 items-center gap-2 rounded-md border px-3 focus-within:border-ring">
          <MagnifyingGlass size={14} className="shrink-0 text-muted-foreground" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ค้นหา indicator" aria-label="ค้นหา indicator"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
        </label>
        <div className="flex flex-wrap gap-1.5">
          {(["all", ...categories] as Filter[]).map((c) => (
            <button key={c} type="button" onClick={() => setFilter(c)} aria-pressed={filter === c}
              className={cn("h-7 rounded-full border px-2.5 text-[11px] transition-colors", filter === c ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
              {c === "all" ? "ทั้งหมด" : CATEGORY_LABELS[c]}
            </button>
          ))}
        </div>
        <ul className="divide-y rounded-md border">
          {items.map((d) => {
            const active = multi ? selected.includes(d.id) : d.id === selected;
            return (
              <li key={d.id}>
                <button type="button" onClick={() => { onPick(d.id); if (!multi) onClose(); }} aria-pressed={active}
                  className={cn("flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-muted/50", active && "bg-primary/10")}>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <SourceBadge source={sourceOf(d)} />
                      <span className="truncate text-xs font-semibold">{d.name}</span>
                      <span className="shrink-0 text-[9px] text-muted-foreground">{CATEGORY_LABELS[d.category]}</span>
                    </span>
                    <span className="mt-0.5 line-clamp-2 block text-[10px] leading-snug text-muted-foreground">{d.longRule ?? d.description ?? ""}</span>
                  </span>
                  {active && <Check size={14} weight="bold" className="mt-0.5 shrink-0 text-primary" />}
                </button>
              </li>
            );
          })}
          {items.length === 0 && <li className="px-3 py-6 text-center text-xs text-muted-foreground">ไม่พบ indicator ที่ค้นหา</li>}
        </ul>
      </div>
    </Sheet>
  );
}
