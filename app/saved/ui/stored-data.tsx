"use client";

import { useEffect, useMemo, useState } from "react";
import { Database, HardDrives, ShieldCheck, Trash } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { BYTES_PER_BAR, type StorageInfo, type StoredBarsMeta } from "@/app/klines/lib/kline-store";
import { fmtBytes, fmtDate, fmtDays } from "@/app/klines/lib/format";

/** Delete button that asks once more: the first press arms it, the second one deletes */
export function ConfirmDelete({ onConfirm, label, children, className, icon }: {
  onConfirm: () => void;
  /** aria-label / tooltip of the unarmed button */
  label: string;
  children?: React.ReactNode;
  className?: string;
  icon?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  if (armed) {
    return (
      <Button variant="destructive" size="sm" className={className} onClick={() => { setArmed(false); onConfirm(); }} onBlur={() => setArmed(false)} autoFocus>
        <Trash size={12} /> ยืนยันลบ
      </Button>
    );
  }
  return (
    <Button variant="outline" size={icon ? "icon-sm" : "sm"} className={className} onClick={() => setArmed(true)} aria-label={label} title={label}>
      <Trash size={12} />{children}
    </Button>
  );
}

/** Stored candlestick bars: space used / left, and every coin with its timeframes */
export function StoredData({ list, space, keepOn, onKeep, onDelete, onClear, onPersist, persistDenied }: {
  list: StoredBarsMeta[];
  space: StorageInfo | null;
  keepOn: boolean;
  onKeep: (v: boolean) => void;
  onDelete: (symbol: string, interval?: string) => void;
  onClear: () => void;
  onPersist: () => void;
  /** The browser was asked for durable storage and declined */
  persistDenied: boolean;
}) {
  const coins = useMemo(() => {
    const by = new Map<string, StoredBarsMeta[]>();
    for (const m of list) by.set(m.symbol, [...(by.get(m.symbol) ?? []), m]);
    // Most recently updated coin first
    return [...by].map(([symbol, sets]) => ({ symbol, sets, bars: sets.reduce((n, m) => n + m.bars, 0), at: Math.max(...sets.map((m) => m.savedAt)) }))
      .sort((a, b) => b.at - a.at);
  }, [list]);
  const totalBars = list.reduce((n, m) => n + m.bars, 0);
  const left = space ? Math.max(0, space.quota - space.usage) : null;
  const usedPct = space ? Math.min(100, (space.usage / space.quota) * 100) : 0;

  return (
    <div className="space-y-4">
      <section className="border bg-card" aria-labelledby="space-title">
        <h2 id="space-title" className="flex items-center gap-1.5 border-b px-3 py-2 text-xs font-semibold">
          <HardDrives size={14} /> พื้นที่เก็บข้อมูลในเครื่อง
        </h2>
        <div className="grid divide-y md:grid-cols-2 md:divide-x md:divide-y-0">
          <div className="flex items-start gap-3 p-3">
            <Switch checked={keepOn} onChange={onKeep} aria-label="เก็บข้อมูลแท่งเทียนไว้ในเครื่อง" className="mt-0.5" />
            <div className="min-w-0">
              <p className="text-[11px] font-medium">เก็บข้อมูลแท่งเทียนไว้ในเครื่อง</p>
              <p className="mt-0.5 text-[10px] leading-snug text-muted-foreground">
                ข้อมูลที่โหลดในหน้ากราฟจะถูกเก็บลงฐานข้อมูลของเบราว์เซอร์ (IndexedDB) แยกตามเหรียญและช่วงเวลา
                เปิดครั้งถัดไปจึงดึงเฉพาะแท่งใหม่มาต่อ · เก็บได้หลายเหรียญจนกว่าพื้นที่จะเต็ม และไม่ถูกลบเองเมื่อดูเหรียญอื่น
              </p>
              {!keepOn && <p className="mt-1 text-[10px] text-warn">ปิดอยู่ — ข้อมูลที่เก็บไว้จะไม่ถูกใช้และไม่อัปเดต หน้ากราฟจะโหลดใหม่ทั้งหมดทุกครั้ง</p>}
            </div>
          </div>

          <div className="space-y-2 p-3">
            {space && left !== null ? (
              <>
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-[11px] font-medium">พื้นที่ที่เหลือ</p>
                  <p className="text-sm font-bold tabular-nums">{fmtBytes(left)}</p>
                </div>
                <div className="h-1.5 w-full bg-muted" role="progressbar" aria-label="พื้นที่ที่ใช้ไป" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(usedPct)}>
                  <div className={cn("h-full", usedPct > 85 ? "bg-down" : usedPct > 60 ? "bg-warn" : "bg-primary")} style={{ width: `${Math.max(usedPct, space.usage > 0 ? 1 : 0)}%` }} />
                </div>
                <p className="text-[10px] tabular-nums text-muted-foreground">
                  ใช้ไป {fmtBytes(space.usage)} จากที่เบราว์เซอร์ให้เว็บนี้ {fmtBytes(space.quota)} ({usedPct < 0.1 ? "< 0.1" : usedPct.toFixed(1)}%)
                  {totalBars > 0 && ` · เป็นข้อมูลแท่งเทียน ≈ ${fmtBytes(Math.min(space.usage, totalBars * BYTES_PER_BAR))}`}
                </p>
                {space.persisted ? (
                  <p className="flex items-center gap-1 text-[10px] text-up"><ShieldCheck size={12} weight="fill" /> เก็บแบบถาวร — เบราว์เซอร์จะไม่ลบข้อมูลนี้เอง</p>
                ) : persistDenied ? (
                  <p className="text-[10px] leading-snug text-warn">
                    เบราว์เซอร์ยังไม่อนุญาตให้เก็บแบบถาวร — ข้อมูลยังอยู่ตามปกติ แต่อาจถูกลบเมื่อพื้นที่เครื่องเหลือน้อยมาก
                    (Chrome จะอนุญาตเองเมื่อบุ๊กมาร์กหรือติดตั้งเว็บนี้เป็นแอป หรือใช้งานเป็นประจำ)
                  </p>
                ) : (
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] leading-snug text-muted-foreground">
                    <span className="min-w-0 flex-1">เบราว์เซอร์อาจลบข้อมูลเองได้เมื่อพื้นที่เครื่องเหลือน้อยมาก</span>
                    <Button variant="outline" size="xs" onClick={onPersist}><ShieldCheck size={12} /> ขอเก็บแบบถาวร</Button>
                  </p>
                )}
              </>
            ) : (
              <p className="text-[11px] text-muted-foreground">เบราว์เซอร์นี้ไม่บอกขนาดพื้นที่ที่เหลือ{totalBars > 0 && ` · ข้อมูลแท่งเทียนที่เก็บ ≈ ${fmtBytes(totalBars * BYTES_PER_BAR)}`}</p>
            )}
          </div>
        </div>
      </section>

      <section className="space-y-2" aria-labelledby="coins-title">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id="coins-title" className="text-xs font-semibold">
            เหรียญที่เก็บไว้
            {coins.length > 0 && (
              <span className="ml-1 font-normal tabular-nums text-muted-foreground">
                ({coins.length} เหรียญ · {list.length} ช่วงเวลา · {totalBars.toLocaleString()} แท่ง)
              </span>
            )}
          </h2>
          {coins.length > 1 && <ConfirmDelete onConfirm={onClear} label="ลบข้อมูลแท่งเทียนทั้งหมด" className="ml-auto">ลบทั้งหมด</ConfirmDelete>}
        </div>

        {coins.length === 0 ? (
          <div className="grid place-items-center gap-2 border border-dashed px-4 py-10 text-center">
            <Database size={26} className="text-muted-foreground" />
            <p className="text-sm font-semibold">ยังไม่มีข้อมูลแท่งเทียนที่เก็บไว้</p>
            <p className="max-w-sm text-[11px] leading-relaxed text-muted-foreground">
              {keepOn ? "เมื่อโหลดข้อมูลเหรียญใดในหน้ากราฟ เหรียญและช่วงเวลานั้นจะมาอยู่ที่นี่โดยอัตโนมัติ" : "เปิดสวิตช์ด้านบนก่อน แล้วโหลดข้อมูลในหน้ากราฟ"}
            </p>
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {coins.map((c) => (
              <li key={c.symbol} className="min-w-0 border bg-card">
                <div className="flex items-center gap-2 border-b px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{c.symbol}</p>
                    <p className="text-[10px] tabular-nums text-muted-foreground">
                      {c.sets.length} ช่วงเวลา · {c.bars.toLocaleString()} แท่ง · ≈ {fmtBytes(c.bars * BYTES_PER_BAR)}
                    </p>
                  </div>
                  <ConfirmDelete onConfirm={() => onDelete(c.symbol)} label={`ลบ ${c.symbol} ทุกช่วงเวลา`}>ลบเหรียญ</ConfirmDelete>
                </div>
                <ul className="divide-y">
                  {c.sets.map((m) => (
                    <li key={m.interval} className="flex items-center gap-2.5 px-3 py-1.5">
                      <span className="w-9 shrink-0 bg-muted py-0.5 text-center text-[11px] font-semibold tabular-nums">{m.interval}</span>
                      <div className="min-w-0 flex-1 text-[10px] tabular-nums">
                        <p>
                          <span className="font-medium">{m.bars.toLocaleString()} แท่ง</span>
                          <span className="text-muted-foreground"> · ≈ {fmtBytes(m.bars * BYTES_PER_BAR)} · {fmtDays(m.to - m.from)}</span>
                        </p>
                        <p className="text-muted-foreground">{fmtDate(m.from, true)} → {fmtDate(m.to, true)} · อัปเดต {fmtDate(m.savedAt)}</p>
                      </div>
                      <ConfirmDelete icon onConfirm={() => onDelete(m.symbol, m.interval)} label={`ลบ ${m.symbol} ${m.interval}`} />
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
