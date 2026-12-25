"use client";

import { useState } from "react";
import { ChartLine, SlidersHorizontal, Target } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { fmtPct, toneClass } from "../../lib/format";
import { rowKey, type LabSummary, type ParamStat } from "../lib/results";
import { refOf } from "../lib/setup";
import type { LabRun } from "../lib/store";
import { stopShape, stopText, usesStops } from "../lib/tune";
import { Caution, nameOf, useLabWords } from "./parts";
import { PartsNote, SetupChips, type RowActions, type SetupLabel } from "./top-list";

const PAGE = 15;

/** One parameter: a cell per value tried, colored by what the backtests with that value made on average */
function ParamRow({ p, parts }: { p: ParamStat; parts: boolean }) {
  if (!p.values.length) return null;
  const best = p.values.reduce((a, v) => (v.train > a.train ? v : a));
  return (
    <div className="space-y-1">
      <p className="text-[11px] font-medium">{p.label} <span className="font-normal text-muted-foreground">· ตั้งไว้ {p.now}</span></p>
      <div className="flex gap-px overflow-x-auto">
        {p.values.map((v) => {
          const a = Math.min(0.55, 0.08 + Math.abs(v.train) / 220);
          return (
            <div key={v.v} title={`เฉลี่ยจาก ${v.n.toLocaleString()} ชุดค่า · ทั้งช่วง ${fmtPct(v.ret, 1)}`}
              style={{ backgroundColor: v.train >= 0 ? `rgba(16,185,129,${a})` : `rgba(239,68,68,${a})` }}
              className={cn("flex min-w-[64px] flex-1 flex-col items-center px-1 py-1 text-[10px] leading-tight tabular-nums", v === best && "ring-2 ring-inset ring-foreground")}>
              <span className="text-[11px] font-semibold">{v.v}{v.v === p.now && <span className="ml-0.5 font-normal opacity-70">•</span>}</span>
              <span>{fmtPct(v.train, Math.abs(v.train) < 10 ? 1 : 0)}</span>
              {parts && v.test !== null && <span className={cn("opacity-90", v.test < 0 && v.train > 0 && "font-semibold")}>ตรวจ {fmtPct(v.test, Math.abs(v.test) < 10 ? 1 : 0)}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * What the run found when it looked for settings: per strategy what every value of every parameter did, and which
 * Stop Loss / Take Profit sets helped against the trade settings as they were.
 */
export function TuneView({ run, sum, act, labelOf }: { run: LabRun; sum: LabSummary; act: RowActions; labelOf: SetupLabel }) {
  const [limit, setLimit] = useState(PAGE);
  const { cautions } = useLabWords();
  const single = run.datasets.length === 1;
  const stopsOf = sum.done.find((d) => d.stops)?.stops ?? [];
  const own = run.plan.stopsOn ? run.strategies.filter((s) => !usesStops(s, run.params[s])) : [];

  return (
    <div className="space-y-3">
      {sum.tune.length > 0 && (
        <section className="border bg-card">
          <p className="flex items-start gap-1.5 border-b px-3 py-2 text-[10px] leading-snug text-muted-foreground">
            <SlidersHorizontal size={12} className="mt-px shrink-0" />
            <span>
              1 ช่อง = ค่าเฉลี่ยของทุกชุดค่าที่ใช้ค่านั้น (พารามิเตอร์อื่นเป็นอะไรก็ได้ · SL / TP และตัวกรองตามที่ตั้งไว้){sum.parts && " · ตัวเลขบน = ช่วงหาค่า · “ตรวจ” = ช่วงที่ไม่ได้ใช้เลือกค่า"} · • = ค่าที่ตั้งไว้ · กรอบ = ดีสุดในช่วงหาค่า ·
              ค่าที่ช่องข้างเคียงก็ดีด้วยน่าเชื่อกว่าค่าที่ดีอยู่ช่องเดียว
            </span>
          </p>
          {cautions && <Caution className="border-b px-3 py-2">{cautions.tune}</Caution>}
          <ul className="divide-y">
            {sum.tune.map((t) => {
              const st = sum.perStrategy.find((x) => x.s === t.s);
              const at = st ? sum.done.find((d) => sum.byKey.has(rowKey(st.s, d.key, st.f, st.p, st.x))) : undefined;
              const row = st && at ? sum.byKey.get(rowKey(st.s, at.key, st.f, st.p, st.x)) : undefined;
              const text = st ? labelOf(st, at?.key ?? null) : { params: "", stops: "" };
              return (
                <li key={t.s} className="space-y-2.5 px-3 py-3">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p className="min-w-0 flex-1 basis-40 truncate text-xs font-semibold">{nameOf(t.s)} <span className="font-normal text-muted-foreground">· ลอง {t.sets.toLocaleString()} ชุดค่า</span></p>
                    {st && <span className={cn("shrink-0 text-sm font-bold tabular-nums", toneClass(st.avg))}>{fmtPct(st.avg, 1)}</span>}
                  </div>
                  {st && (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] tabular-nums text-muted-foreground">
                      <span className="shrink-0">ดีสุด{single ? "" : " (เฉลี่ยทุกชุดข้อมูล)"}:</span>
                      <SetupChips f={st.f} params={text.params} stops={text.stops} showFilter={sum.filters.length > 0} tuned />
                      {st.p + st.x > 0 || st.f ? <span className={cn("shrink-0", toneClass(st.avg - st.base))}>{fmtPct(st.avg - st.base, 1)} จากค่าที่ตั้งไว้</span> : <span className="shrink-0">ไม่มีชุดไหนดีกว่าในช่วงหาค่า</span>}
                      {st.train !== undefined && st.test !== undefined && <PartsNote train={st.train} test={st.test} />}
                      {row && at && (
                        <button type="button" onClick={() => act.onOpen(refOf(row, at.key))} title="ดูกราฟ + สรุปของการตั้งค่านี้"
                          className="inline-flex h-7 shrink-0 items-center gap-1 border px-2 text-[10px] text-muted-foreground hover:border-primary hover:text-foreground">
                          <ChartLine size={12} /> ดูกราฟ
                        </button>
                      )}
                    </div>
                  )}
                  {t.params.map((p) => <ParamRow key={p.key} p={p} parts={sum.parts} />)}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {sum.tuneFailed.length > 0 && (
        <p className="border-l-2 border-warn/60 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
          <b className="text-warn">ไม่มีผลของ {sum.tuneFailed.length} กลยุทธ์</b> — รันไม่ได้ทุกชุดค่า เพราะข้อมูลสั้นกว่าช่วงอุ่นเครื่องของ indicator (เพิ่มช่วงเวลาในขั้น 1 แล้วรันใหม่):{" "}
          {sum.tuneFailed.slice(0, 8).map(nameOf).join(", ")}{sum.tuneFailed.length > 8 && ` +${sum.tuneFailed.length - 8}`}
        </p>
      )}

      {sum.stops.length > 0 && (
        <section className="border bg-card">
          <p className="flex items-start gap-1.5 border-b px-3 py-2 text-[10px] leading-snug text-muted-foreground">
            <Target size={12} className="mt-px shrink-0" />
            <span>
              ตัวเลขขวา = กำไรที่เปลี่ยนไปเมื่อใช้ SL / TP ชุดนั้น เทียบกับที่ตั้งไว้ ของกลยุทธ์ + การตั้งค่าเดียวกันบนชุดข้อมูลเดียวกัน (เฉลี่ยทุกคู่)
              {!single && " · ชุดแบบ % มีตัวเลขต่างกันในแต่ละชุดข้อมูล จึงแสดงเป็นเท่าของ ATR ที่ใช้คิด"}
              {own.length > 0 && ` · ไม่ได้ลองกับ ${own.slice(0, 3).map(nameOf).join(", ")}${own.length > 3 ? ` +${own.length - 3}` : ""} (ออกเอง)`}
            </span>
          </p>
          {cautions && <Caution className="border-b px-3 py-2">{cautions.stops}</Caution>}
          <ul className="divide-y">
            {sum.stops.slice(0, limit).map((st, i) => {
              const set = stopsOf[st.x];
              return (
                <li key={st.x} className="flex items-center gap-2.5 px-3 py-2">
                  <span className={cn("w-5 shrink-0 self-start pt-0.5 text-center text-[11px] tabular-nums", i < 3 ? "font-bold" : "text-muted-foreground")}>{i + 1}</span>
                  <span className="min-w-0 flex-1 space-y-0.5">
                    <span className="block truncate text-xs font-medium">{set ? (single ? stopText(set) : stopShape(set)) : `ชุดที่ ${st.x}`}</span>
                    <span className="block text-[10px] tabular-nums text-muted-foreground">
                      ดีขึ้น {st.improved.toLocaleString()}/{st.n.toLocaleString()} คู่ · กำไรเฉลี่ย <span className={toneClass(st.avg)}>{fmtPct(st.avg, 1)}</span>
                      {st.test !== null && <> · ช่วงตรวจเปลี่ยน <b className={toneClass(st.test)}>{fmtPct(st.test, 1)}</b></>}
                    </span>
                  </span>
                  <span className={cn("w-16 shrink-0 text-right text-sm font-bold tabular-nums", toneClass(st.delta))}>{fmtPct(st.delta, 1)}</span>
                  {st.best && (
                    <button type="button" onClick={() => act.onOpen(refOf(st.best!.row, st.best!.key))} title="ดูกราฟ + สรุปของรอบที่ดีที่สุดของ SL / TP ชุดนี้"
                      aria-label={`ดูกราฟของ ${nameOf(st.best.row.s)} กับ SL / TP ชุดนี้`}
                      className="grid size-8 shrink-0 place-items-center border text-muted-foreground hover:border-primary hover:text-foreground"><ChartLine size={14} /></button>
                  )}
                </li>
              );
            })}
          </ul>
          {sum.stops.length > limit && (
            <button type="button" onClick={() => setLimit((n) => n + PAGE)} className="h-10 w-full border-t text-[11px] text-muted-foreground hover:text-foreground">
              ดูเพิ่ม (เหลือ {(sum.stops.length - limit).toLocaleString()} ชุด)
            </button>
          )}
        </section>
      )}
    </div>
  );
}
