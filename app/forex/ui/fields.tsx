"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { BellRinging, ChartLineUp, CircleNotch, Flask, LockKey, Minus, Plus, XCircle } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { ParamDef } from "@/lib/engine/types";
import { isFxOpen } from "@/lib/forex/calendar";
import { Section } from "@/app/trading/Binance/ui/parts";

/** Number input that can be cleared and typed freely; commits valid numbers, clamps on blur */
export function NumInput({ value, onChange, min, max, step, className, ariaLabel }: {
  value: number; onChange: (v: number) => void; min: number; max: number; step: number; className?: string; ariaLabel?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      inputMode="decimal"
      aria-label={ariaLabel}
      value={draft ?? String(value)}
      step={step}
      min={min}
      max={max}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        setDraft(e.target.value);
        const v = parseFloat(e.target.value);
        if (Number.isFinite(v) && v >= min && v <= max) onChange(v);
      }}
      onBlur={() => {
        if (draft === null) return;
        const v = parseFloat(draft);
        onChange(Math.min(max, Math.max(min, Number.isFinite(v) ? v : value)));
        setDraft(null);
      }}
      className={cn("h-9 rounded-md border bg-transparent px-2 text-xs tabular-nums outline-none focus:border-ring [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none", className)}
    />
  );
}

/** Label above, control below, optional unit after the control */
export function Labeled({ label, hint, unit, children, className }: { label: ReactNode; hint?: ReactNode; unit?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cn("block space-y-1", className)}>
      <span className="block text-[11px] font-medium">{label}</span>
      <span className="flex items-center gap-1.5">{children}{unit && <span className="shrink-0 text-[10px] text-muted-foreground">{unit}</span>}</span>
      {hint && <span className="block text-[10px] leading-snug text-muted-foreground">{hint}</span>}
    </label>
  );
}

export function Toggle({ on, onChange, label, hint, disabled }: { on: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean }) {
  return (
    <label className={cn("flex items-start gap-3 rounded-md border px-3 py-2.5", on && "border-primary/50 bg-muted/40", disabled ? "opacity-70" : "cursor-pointer")}>
      <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}
        className={cn("relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors", on ? "bg-primary" : "bg-muted-foreground/30")}>
        <span className={cn("absolute top-0.5 size-4 rounded-full bg-background shadow transition-all", on ? "left-[18px]" : "left-0.5")} />
      </button>
      <span className="min-w-0">
        <span className="block text-[11px] font-medium">{label}</span>
        {hint && <span className="mt-0.5 block text-[10px] leading-snug text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}

const decimals = (step: number) => (String(step).includes(".") ? String(step).split(".")[1].length : 0);

/** One parameter of an indicator: a switch, a choice list or a number with − / + */
export function ParamField({ pd, value, onChange }: { pd: ParamDef; value: number; onChange: (v: number) => void }) {
  if (pd.toggle) return <Toggle on={value >= 0.5} onChange={(v) => onChange(v ? 1 : 0)} label={pd.label} hint={pd.hint} disabled={pd.locked} />;
  const changed = value !== pd.default;
  if (pd.options) {
    return (
      <Labeled label={<>{pd.label}{changed && <span className="ml-1.5 text-[9px] font-normal text-warn">ค่าเริ่มต้น {pd.options[pd.default]}</span>}</>} hint={pd.hint}>
        <select value={Math.round(value)} disabled={pd.locked} onChange={(e) => onChange(Number(e.target.value))}
          className="h-9 w-full rounded-md border bg-background px-2 text-xs outline-none focus:border-ring">
          {pd.options.map((o, i) => <option key={o} value={i}>{o}</option>)}
        </select>
      </Labeled>
    );
  }
  const dec = decimals(pd.step);
  const clamp = (v: number) => Math.min(pd.max, Math.max(pd.min, +v.toFixed(dec)));
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-medium leading-snug">{pd.label}</p>
        <p className="truncate text-[10px] text-muted-foreground">{changed ? <span className="text-warn">ค่าเริ่มต้น {pd.default}</span> : pd.hint}</p>
      </div>
      <div className="flex shrink-0">
        <button type="button" aria-label={`ลด ${pd.label}`} disabled={pd.locked} onClick={() => onChange(clamp(value - pd.step))} className="grid size-9 place-items-center rounded-l-md border border-r-0 hover:bg-muted disabled:opacity-40"><Minus size={12} /></button>
        <NumInput value={value} onChange={onChange} min={pd.min} max={pd.max} step={pd.step} className="w-16 rounded-none text-center" ariaLabel={pd.label} />
        <button type="button" aria-label={`เพิ่ม ${pd.label}`} disabled={pd.locked} onClick={() => onChange(clamp(value + pd.step))} className="grid size-9 place-items-center rounded-r-md border border-l-0 hover:bg-muted disabled:opacity-40"><Plus size={12} /></button>
      </div>
    </div>
  );
}

/** Password gate of the Forex pages — the same password as /alerts, remembered by the same device entry */
export function Unlock({ busy, error, onSubmit }: { busy: boolean; error: string | null; onSubmit: (password: string) => void }) {
  const [value, setValue] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim()) onSubmit(value.trim());
  };
  return (
    <Section title={<span className="flex items-center gap-1.5"><LockKey size={15} /> ใส่รหัสผ่าน</span>}
      desc="รหัสเดียวกับหน้าแจ้งเตือน (ALERTS_PASSWORD) — ข้อมูล forex ใช้โควตาของคีย์ข้อมูล จึงไม่เปิดให้ทุกคน ใส่ครั้งเดียว เครื่องนี้จะจำไว้">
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

/** " · ตลาดปิด" while the forex market is closed (checked every minute) */
export function MarketClosed({ className }: { className?: string }) {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const check = () => setOpen(isFxOpen(Date.now()));
    const first = setTimeout(check, 0);
    const t = setInterval(check, 60_000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, []);
  return open ? null : <span className={className}>· ตลาดปิด</span>;
}

/** The Forex pages */
export function FxNav({ current, alerts }: { current: "chart" | "lab" | "alerts"; /** Strategies the server follows (shown as a count) */ alerts?: number }) {
  const item = (id: "chart" | "lab" | "alerts", href: string, label: ReactNode) => (
    <Link href={href} aria-current={current === id ? "page" : undefined}
      className={cn("flex h-8 items-center gap-1.5 rounded-full px-3 text-xs transition-colors", current === id ? "bg-primary font-semibold text-primary-foreground" : "font-medium text-muted-foreground hover:text-foreground")}>
      {label}
    </Link>
  );
  return (
    <nav aria-label="หน้า Forex" className="flex shrink-0 items-center gap-0.5 rounded-full border bg-muted p-1">
      {item("chart", "/forex", <><ChartLineUp size={14} /> <span className="max-sm:sr-only">กราฟ</span></>)}
      {item("lab", "/forex/lab", <><Flask size={14} /> <span className="max-sm:sr-only">ห้องทดสอบ</span></>)}
      {item("alerts", "/forex/alerts", <><BellRinging size={14} /> <span className="max-sm:sr-only">แจ้งเตือน</span>{!!alerts && <span className="tabular-nums">{alerts}</span>}</>)}
    </nav>
  );
}
