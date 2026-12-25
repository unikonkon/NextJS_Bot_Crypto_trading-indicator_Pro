"use client";

import { useMemo, useState } from "react";
import { Check, Warning } from "@phosphor-icons/react";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { fmtDay, toneClass } from "../lib/format";
import { STYLES, styleOf } from "../lib/styles";
import type { Preview } from "../lib/use-previews";
import { StyleIcon } from "./style-icon";
import { CoinWins, shortPct } from "./try-parts";

type Sort = "dd" | "ret" | "wins";
const SORTS: { value: Sort; label: string }[] = [
  { value: "dd", label: "ร่วงน้อยสุด" },
  { value: "ret", label: "ได้มากสุด" },
  { value: "wins", label: "กำไรหลายเหรียญสุด" },
];

/** Money on a scale where doubling is the same height everywhere, so one huge line does not flatten the rest */
const height = (pct: number) => Math.log(Math.max(0.03, 1 + pct / 100));

interface Scale { min: number; max: number }

function path(line: number[], s: Scale, w: number, h: number): string {
  const n = line.length - 1;
  return `M${line.map((v, i) => `${((i / n) * w).toFixed(1)} ${(((s.max - height(v)) / (s.max - s.min || 1)) * h).toFixed(1)}`).join("L")}`;
}

/** Every style's money line next to each other: all on one drawing, and one by one on the same scale */
export function CompareBoard({ open, onClose, current, previews, wins, hold, from, to, where, off, onForce, onPick }: {
  open: boolean;
  onClose: () => void;
  current: string;
  /** Result per style id (missing = being tested) */
  previews: Record<string, Preview | undefined>;
  wins: Record<string, number | null>;
  /** Buying and holding at the same times, % */
  hold: number[];
  from: number;
  to: number;
  where: string;
  /** Too many bars to test everything unasked */
  off: boolean;
  onForce: () => void;
  onPick: (id: string) => void;
}) {
  const [sort, setSort] = useState<Sort>("dd");
  const [picked, setPicked] = useState<string | null>(null);
  const chosen = picked ?? (styleOf(current) ? current : null);

  const rows = useMemo(() => {
    const list = STYLES.map((s) => {
      const p = previews[s.id];
      return { s, p, line: p && !p.error && p.line ? [0, ...p.line] : null, win: wins[s.id] ?? -1 };
    });
    // Nothing traded is no result: such a style must not lead because it never fell
    const dead = (r: (typeof list)[number]) => (!r.p || r.p.error ? 2 : r.p.trades === 0 ? 1 : 0);
    return list.sort((a, b) => dead(a) - dead(b)
      || (sort === "dd" ? (a.p?.dd ?? 0) - (b.p?.dd ?? 0) : sort === "wins" ? b.win - a.win || (b.p?.ret ?? 0) - (a.p?.ret ?? 0) : (b.p?.ret ?? 0) - (a.p?.ret ?? 0)));
  }, [previews, wins, sort]);
  const holdLine = useMemo(() => [0, ...hold], [hold]);
  const scale = useMemo<Scale>(() => {
    const all = [...holdLine, ...rows.flatMap((r) => r.line ?? [])].map(height);
    return { min: Math.min(...all), max: Math.max(...all) };
  }, [rows, holdLine]);
  const waiting = !off && rows.some((r) => !r.p);
  const holdRet = hold.length ? hold[hold.length - 1] : 0;
  const better = rows.filter((r) => r.p && !r.p.error && r.p.trades > 0 && r.p.ret > holdRet).length;
  const zero = (scale.max / (scale.max - scale.min || 1)) * 150;
  const main = rows.find((r) => r.s.id === chosen);
  const noWins = Object.values(wins).every((n) => n === null);

  return (
    <Sheet open={open} onClose={onClose} title="เทียบเส้นเงินทุกสไตล์" description={`${where} ด้วยค่าที่ตั้งอยู่ตอนนี้`}
      footer={main && !off ? (
        <button type="button" disabled={main.s.id === current} onClick={() => onPick(main.s.id)} className="flex h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-primary px-3 text-sm font-semibold text-primary-foreground disabled:bg-muted disabled:text-muted-foreground">
          <span className="truncate">{main.s.id === current ? `กำลังใช้ “${main.s.name}” อยู่` : `ใช้ “${main.s.name}”`}</span>
        </button>
      ) : undefined}>
      <div className="space-y-3 px-4 py-4">
        <p className="flex gap-1.5 text-xs leading-snug text-warn">
          <Warning size={14} className="mt-px shrink-0" />
          <span>อย่าเลือกแค่เพราะเป็นที่หนึ่งวันนี้ เราลองกับ 20 เหรียญ: สไตล์ที่ได้มากสุดของปีหนึ่ง ปีถัดไปได้ที่หนึ่งอีกแค่ 9 ใน 80 ครั้ง และอยู่ครึ่งบนแค่ 40 ใน 80 เท่ากับโยนเหรียญ</span>
        </p>
        {off ? (
          <div className="flex items-center gap-3 rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1">ข้อมูลเยอะเกินกว่าจะคำนวณทุกสไตล์ไว้ล่วงหน้า</span>
            <button type="button" onClick={onForce} className="h-11 shrink-0 rounded-lg border px-3 font-medium text-foreground hover:bg-muted">คำนวณให้ดู</button>
          </div>
        ) : (
          <>
            <figure className="rounded-xl border bg-card p-3">
              <svg viewBox="0 0 300 150" preserveAspectRatio="none" className="block h-40 w-full overflow-visible" role="img" aria-label="เส้นเงินของทุกสไตล์ และการถือเฉยๆ">
                <line x1="0" x2="300" y1={zero} y2={zero} className="stroke-foreground/25" strokeWidth="1" vectorEffect="non-scaling-stroke" />
                {rows.map((r) => r.line && r.s.id !== chosen && <path key={r.s.id} d={path(r.line, scale, 300, 150)} className="fill-none stroke-muted-foreground/35" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
                {hold.length > 1 && <path d={path(holdLine, scale, 300, 150)} className="fill-none stroke-warn" strokeWidth="1.6" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />}
                {main?.line && <path d={path(main.line, scale, 300, 150)} className="fill-none stroke-primary" strokeWidth="2.4" vectorEffect="non-scaling-stroke" />}
              </svg>
              <div className="mt-1 flex justify-between text-[11px] tabular-nums text-muted-foreground"><span>{fmtDay(from)}</span><span>{fmtDay(to)}</span></div>
              <figcaption className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                {main && <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 bg-primary" />{main.s.name}</span>}
                <span className="flex items-center gap-1.5"><span className="w-4 border-t-2 border-dashed border-warn" />ถือเฉยๆ {shortPct(holdRet)}</span>
                <span className="flex items-center gap-1.5"><span className="h-px w-4 bg-muted-foreground/60" />สไตล์อื่น</span>
              </figcaption>
            </figure>
            <p className="text-xs text-muted-foreground" role="status">{waiting ? "กำลังคำนวณ…" : `ได้มากกว่าถือเฉยๆ ${better} จาก ${STYLES.length} สไตล์`}</p>
            <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="เรียงตาม">
              {SORTS.filter((s) => s.value !== "wins" || !noWins).map((s) => (
                <button key={s.value} type="button" aria-pressed={sort === s.value} onClick={() => setSort(s.value)}
                  className={cn("min-h-11 rounded-lg border px-1.5 text-xs leading-tight", sort === s.value ? "border-primary bg-primary/10 font-semibold ring-1 ring-primary" : "text-muted-foreground hover:bg-muted/50")}>{s.label}</button>
              ))}
            </div>
            <ul className="space-y-1.5">
              {rows.map(({ s, p, line }) => (
                <li key={s.id}>
                  <button type="button" aria-pressed={s.id === chosen} onClick={() => setPicked(s.id)}
                    className={cn("grid w-full grid-cols-[minmax(0,1fr)_4.5rem_3.75rem] items-center min-[360px]:grid-cols-[3rem_minmax(0,1fr)_5.5rem_3.75rem] gap-2 rounded-lg border px-2 py-2 text-left", s.id === chosen ? "border-primary bg-primary/10 ring-1 ring-primary" : "hover:bg-muted/50")}>
                    <StyleIcon style={s} className="hidden h-7 w-12 min-[360px]:block" />
                    <span className="min-w-0">
                      <span className="flex items-start gap-1 text-xs font-semibold leading-tight">{s.name}{s.id === current && <Check size={12} weight="bold" className="shrink-0 text-primary" aria-label="ใช้อยู่" />}</span>
                      <CoinWins n={wins[s.id] ?? null} />
                    </span>
                    {line ? (
                      <svg viewBox="0 0 88 32" preserveAspectRatio="none" className="h-8 w-full overflow-visible" aria-hidden>
                        <path d={path(holdLine, scale, 88, 32)} className="fill-none stroke-warn/70" strokeWidth="1" strokeDasharray="3 2" vectorEffect="non-scaling-stroke" />
                        <path d={path(line, scale, 88, 32)} className="fill-none stroke-primary" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
                      </svg>
                    ) : <span className="text-center text-[11px] text-muted-foreground">{p?.error ? "ทดสอบไม่ได้" : "…"}</span>}
                    <span className="text-right text-[11px] leading-tight tabular-nums text-muted-foreground">
                      {p && !p.error && <><b className={cn("block text-[13px]", p.ruined ? "text-down" : toneClass(p.ret))}>{p.ruined ? "เงินหมด" : shortPct(p.ret)}</b><span className="block">−{p.dd.toFixed(0)}%</span><span className="block">{p.trades} ไม้</span></>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <p className="text-xs leading-relaxed text-muted-foreground">ทุกเส้นใช้มาตราเดียวกัน เงินโตเป็นสองเท่าสูงเท่ากันทุกที่ ตัวเลขสีเทาคือช่วงที่ขาดทุนหนักสุดจากยอด และจำนวนไม้ ผลย้อนหลังไม่ได้บอกว่าต่อไปจะได้เท่านี้</p>
          </>
        )}
      </div>
    </Sheet>
  );
}
