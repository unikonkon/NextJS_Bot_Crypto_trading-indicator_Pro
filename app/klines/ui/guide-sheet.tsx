"use client";

import { useEffect, useRef, useState } from "react";
import { CaretRight, Info } from "@phosphor-icons/react";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { WINS_PERIOD } from "../lib/coin-wins";
import { guidePicks, type GuideAnswers, type GuidePick } from "../lib/guide";
import { styleOf } from "../lib/styles";
import { StyleIcon } from "./style-icon";

const FALLS: { value: number; label: string; hint: string }[] = [
  { value: 15, label: "ไม่เกิน 15%", hint: "100 เหลือ 85 ก็เริ่มนอนไม่หลับ" },
  { value: 30, label: "ไม่เกิน 30%", hint: "100 เหลือ 70 ยังรอได้" },
  { value: 50, label: "50% ก็ไหว", hint: "100 เหลือ 50 ก็ยังถือตามแผน" },
];
const LOOKS: { value: GuideAnswers["look"]; label: string; hint: string }[] = [
  { value: "1d", label: "วันละครั้ง", hint: "ใช้แท่ง 1 วัน ปิดตอน 7 โมงเช้า" },
  { value: "4h", label: "วันละหลายครั้ง", hint: "ใช้แท่ง 4 ชม. หรือเปิดแจ้งเตือนไว้" },
];
const SHORTS: { value: boolean; label: string; hint: string }[] = [
  { value: false, label: "ไม่ได้ ซื้ออย่างเดียว", hint: "ใช้กับ Spot ได้" },
  { value: true, label: "ชอร์ตได้", hint: "ต้องใช้ Futures เสียได้หมดก้อน" },
];

function Question<T extends string | number | boolean>({ n, title, list, value, onPick, className }: {
  n: number; title: string; list: { value: T; label: string; hint: string }[]; value: T | undefined; onPick: (v: T) => void; className?: string;
}) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-semibold"><span className="mr-1.5 text-muted-foreground">{n}</span>{title}</legend>
      <div className={cn("grid gap-1.5", className)}>
        {list.map((o) => (
          <button key={String(o.value)} type="button" aria-pressed={value === o.value} onClick={() => onPick(o.value)}
            className={cn("min-h-12 rounded-lg border px-3 py-2 text-left transition-colors", value === o.value ? "border-primary bg-primary/10 ring-1 ring-primary" : "hover:border-primary/60 hover:bg-muted/50")}>
            <span className="block text-[13px] font-medium leading-tight">{o.label}</span>
            <span className="block text-xs leading-snug text-muted-foreground">{o.hint}</span>
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** Three questions instead of fifty names: the answers pick from setups already tested on 20 coins. Opened on request, changes nothing until a setup is tapped */
export function GuideSheet({ open, onClose, onPick, blocked }: {
  open: boolean;
  onClose: () => void;
  onPick: (p: GuidePick) => void;
  /** Why a pick cannot be used on the open data (null = it can) */
  blocked: string | null;
}) {
  const [a, setA] = useState<Partial<GuideAnswers>>({});
  const done = a.fall !== undefined && a.look !== undefined && a.short !== undefined;
  const found = done ? guidePicks(a as GuideAnswers) : null;
  const resultRef = useRef<HTMLElement>(null);
  useEffect(() => { if (open && done) resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [open, done]);

  return (
    <Sheet open={open} onClose={onClose} title="ตอบ 3 คำถาม แล้วเลือกให้" description="ยังไม่เปลี่ยนอะไรจนกว่าจะกดใช้ และกดย้อนกลับได้">
      <div className="space-y-5 px-4 py-4">
        <Question n={1} title="เงินลดลงชั่วคราวได้แค่ไหน" list={FALLS} value={a.fall} onPick={(fall) => setA((x) => ({ ...x, fall }))} />
        <Question n={2} title="ดูจอบ่อยแค่ไหน" list={LOOKS} value={a.look} onPick={(look) => setA((x) => ({ ...x, look }))} className="grid-cols-2" />
        <Question n={3} title="ชอร์ตได้ไหม (ขายก่อนแล้วซื้อคืน)" list={SHORTS} value={a.short} onPick={(short) => setA((x) => ({ ...x, short }))} className="grid-cols-2" />

        <section ref={resultRef} aria-live="polite" className="scroll-mt-3 border-t pt-4">
          {!found ? <p className="text-xs text-muted-foreground">ตอบครบ 3 ข้อแล้ว แบบที่เข้ากับคุณจะขึ้นตรงนี้</p> : (
            <div className="space-y-2.5">
              <h3 className="text-sm font-semibold">{found.picks.length ? `ได้ ${found.picks.length} แบบ` : "ไม่มีแบบไหนเข้าเงื่อนไข"}</h3>
              {found.notes.map((n) => <p key={n} className="flex gap-1.5 text-xs leading-snug text-muted-foreground"><Info size={14} className="mt-px shrink-0" />{n}</p>)}
              {blocked && <p className="text-xs leading-snug text-warn">{blocked}</p>}
              <ul className="space-y-2">
                {found.picks.map((p) => {
                  const s = styleOf(p.style)!;
                  return (
                    <li key={p.style} className="rounded-xl border bg-card p-3">
                      <div className="flex items-start gap-3">
                        <StyleIcon style={s} className="h-9 w-16" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold leading-snug">{s.name}</p>
                          <p className="text-xs leading-snug text-muted-foreground">
                            แท่ง {p.tf === "1d" ? "1 วัน" : "4 ชม."} · {p.mode === "long" ? "ซื้ออย่างเดียว" : "ซื้อและชอร์ต"} · {p.calm ? "ลงเงินน้อยลงตอนแกว่งแรง" : "ลงเงินเต็มจำนวน"}
                          </p>
                        </div>
                      </div>
                      <dl className="mt-2.5 grid grid-cols-3 gap-2 text-xs tabular-nums">
                        <div><dt className="leading-tight text-muted-foreground">เหรียญที่กำไร</dt><dd className="text-sm font-bold">{p.wins}<span className="font-normal text-muted-foreground">/20</span></dd></div>
                        <div><dt className="leading-tight text-muted-foreground">ปกติเคยร่วง</dt><dd className="text-sm font-bold">−{p.fall.toFixed(0)}%</dd></div>
                        <div><dt className="leading-tight text-muted-foreground">เข้าราว</dt><dd className="text-sm font-bold">{p.perYear < 10 ? p.perYear.toFixed(1) : p.perYear.toFixed(0)}<span className="font-normal text-muted-foreground"> ไม้ต่อปี</span></dd></div>
                      </dl>
                      <p className="mt-1.5 text-xs leading-snug text-muted-foreground">ถ้าแบ่งเงิน 100 เท่ากัน 20 เหรียญ ครบ 5 ปีเป็น <b className="tabular-nums text-foreground">{100 + p.pot}</b> ทั้งก้อนเคยร่วง −{p.potFall}%</p>
                      <button type="button" disabled={!!blocked} onClick={() => onPick(p)} className="mt-2.5 flex h-11 w-full items-center justify-center gap-1.5 rounded-lg bg-primary text-sm font-semibold text-primary-foreground disabled:opacity-50">
                        ใช้แบบนี้กับกราฟ <CaretRight size={14} />
                      </button>
                    </li>
                  );
                })}
              </ul>
              {found.picks.length > 0 && (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  เรียงจากแบบที่กำไรหลายเหรียญที่สุด ย้อนหลัง {WINS_PERIOD} หักค่าธรรมเนียมและราคาเลื่อนแล้ว “ปกติเคยร่วง” คือค่ากลางของ 20 เหรียญ เหรียญที่คุณเปิดอยู่อาจร่วงหนักกว่านี้ และผลย้อนหลังไม่ได้บอกอนาคต
                </p>
              )}
            </div>
          )}
        </section>
      </div>
    </Sheet>
  );
}
