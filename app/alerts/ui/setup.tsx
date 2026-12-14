"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArrowsClockwise, CheckCircle, CircleNotch, Clock, Warning, XCircle } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AlertsView, ServerStatus } from "@/lib/alerts/types";

/** Current time, refreshed every second (countdowns, "… ago") */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} วินาทีที่แล้ว`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} นาทีที่แล้ว`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} ชม. ที่แล้ว` : `${Math.floor(h / 24)} วันที่แล้ว`;
}

/** The scheduler is considered stopped after this long without a call */
const TICK_STALE_MS = 3 * 60_000;

/** Is the external scheduler calling the server? */
export function SchedulerStrip({ tick, now, busy, onCheck }: { tick: AlertsView["tick"]; now: number; busy: boolean; onCheck: () => void }) {
  const age = tick ? now - tick.at : null;
  const ok = age !== null && age < TICK_STALE_MS;
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 border px-3 py-2.5 text-[11px]", ok ? "bg-card" : "border-warn/50 bg-warn/5")}>
      {ok ? <Clock size={15} className="shrink-0 text-up" /> : <Warning size={15} weight="fill" className="shrink-0 text-warn" />}
      <p className="min-w-0 flex-1 leading-snug">
        {tick === null ? (
          <><b className="text-warn">ตัวตั้งเวลายังไม่เคยเรียก server</b> — ยังไม่มีการตรวจสัญญาณอัตโนมัติ ดูวิธีตั้งที่ “ตั้งค่า server” ข้อ 3</>
        ) : ok ? (
          <>server ตรวจทุกนาที · ครั้งล่าสุด <b className="tabular-nums">{ago(age!)}</b></>
        ) : (
          <><b className="text-warn">ตัวตั้งเวลาหยุดเรียก server</b> — ครั้งล่าสุด {ago(age!)} ระหว่างนี้จะไม่มีแจ้งเตือน · cron-job.org ปิดงานเองเมื่อเรียกล้มเหลวติดกันเกิน 25 ครั้ง ให้เข้าไปเปิดงานอีกครั้ง</>
        )}
      </p>
      <Button variant="outline" size="sm" onClick={onCheck} disabled={busy}>
        {busy ? <CircleNotch size={12} className="animate-spin" /> : <ArrowsClockwise size={12} />} ตรวจเดี๋ยวนี้
      </Button>
    </div>
  );
}

function Step({ n, ok, optional, title, children }: { n: number; ok: boolean; optional?: boolean; title: ReactNode; children: ReactNode }) {
  return (
    <li className="flex gap-2.5 px-3 py-3">
      {ok ? <CheckCircle size={16} weight="fill" className="mt-px shrink-0 text-up" />
        : optional ? <XCircle size={16} className="mt-px shrink-0 text-muted-foreground" />
        : <XCircle size={16} weight="fill" className="mt-px shrink-0 text-down" />}
      <div className="min-w-0 flex-1 space-y-1 text-[11px] leading-relaxed">
        <p className="font-semibold">{n}. {title} <span className={cn("font-normal", ok ? "text-up" : optional ? "text-muted-foreground" : "text-down")}>· {ok ? "พร้อม" : optional ? "ยังไม่ได้ตั้ง (ไม่บังคับ)" : "ยังไม่ได้ตั้ง"}</span></p>
        <div className="space-y-1 text-muted-foreground">{children}</div>
      </div>
    </li>
  );
}

const Var = ({ children }: { children: ReactNode }) => <code className="break-all bg-muted px-1 py-px text-[10px] text-foreground">{children}</code>;

/** What has to be set on the server (Vercel environment variables) and what is still missing */
/** `hasTick`: has the scheduler ever called (null = not known before the password is entered) */
export function SetupGuide({ status, hasTick, origin }: { status: ServerStatus; hasTick: boolean | null; origin: string }) {
  const required = !!status.storage && status.password && status.cron;
  const done = required && hasTick !== false && (status.push || status.telegram);
  return (
    <details className="group border bg-card" open={!done}>
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-semibold hover:bg-muted/40">
        {done ? <CheckCircle size={16} weight="fill" className="text-up" /> : <Warning size={16} weight="fill" className="text-warn" />}
        ตั้งค่า server
        <span className="ml-auto text-[10px] font-normal text-muted-foreground">{done ? "พร้อมใช้งาน" : "ยังตั้งไม่ครบ"} · <span className="group-open:hidden">แสดง</span><span className="hidden group-open:inline">ซ่อน</span></span>
      </summary>
      <p className="border-t px-4 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
        ค่าทั้งหมดใส่ที่ Vercel → โปรเจกต์ → Settings → Environment Variables แล้ว <b className="text-foreground">Redeploy</b> หนึ่งครั้งให้ค่าใหม่มีผล
      </p>
      <ol className="divide-y border-t">
        <Step n={1} ok={!!status.storage} title="ที่เก็บข้อมูล (Upstash Redis · ฟรี)">
          <p>Vercel → แท็บ Storage → สร้างฐานข้อมูล <b>Upstash for Redis</b> แล้วเชื่อมกับโปรเจกต์นี้ — Vercel จะใส่ <Var>KV_REST_API_URL</Var> และ <Var>KV_REST_API_TOKEN</Var> ให้เอง</p>
          <p>หรือสมัครที่ upstash.com แล้วใส่ <Var>UPSTASH_REDIS_REST_URL</Var> กับ <Var>UPSTASH_REDIS_REST_TOKEN</Var> เอง</p>
          {status.storage === "file" && <p className="text-warn">เครื่องนี้รันแบบพัฒนา จึงเก็บเป็นไฟล์ชั่วคราวในเครื่องแทน — บน Vercel ต้องตั้ง Upstash</p>}
        </Step>
        <Step n={2} ok={status.password} title="รหัสผ่านของหน้านี้">
          <p>ตั้ง <Var>ALERTS_PASSWORD</Var> เป็นรหัสที่เดายาก (12 ตัวอักษรขึ้นไป) — ใส่ครั้งเดียวในแต่ละเครื่องที่จะจัดการแจ้งเตือน</p>
        </Step>
        <Step n={3} ok={status.cron && hasTick !== false} title="ตัวตั้งเวลา เรียก server ทุก 1 นาที">
          <p>แพ็กเกจฟรีของ Vercel ตั้งเวลาได้แค่วันละครั้ง จึงใช้บริการภายนอกเรียกแทน เช่น cron-job.org (ฟรี):</p>
          <p>1) ตั้ง <Var>CRON_SECRET</Var> เป็นข้อความสุ่มยาว ๆ · 2) สร้างงานใหม่ ให้เรียกทุก 1 นาที ไปที่</p>
          <p><Var>{origin}/api/alerts/cron?key=ค่าของ CRON_SECRET</Var></p>
          {status.cron && hasTick === false && <p className="text-warn">ตั้ง CRON_SECRET แล้ว แต่ยังไม่มีการเรียกเข้ามา</p>}
        </Step>
        <Step n={4} ok={status.push} optional={status.telegram} title="Web Push (แจ้งเตือนเข้าไอคอนแอป)">
          <p>สร้างคีย์หนึ่งคู่ด้วยคำสั่ง <Var>npx web-push generate-vapid-keys</Var> แล้วใส่ <Var>VAPID_PUBLIC_KEY</Var> กับ <Var>VAPID_PRIVATE_KEY</Var></p>
        </Step>
        <Step n={5} ok={status.telegram} optional={status.push} title="Telegram">
          <p>ใน Telegram คุยกับ <b>@BotFather</b> → <Var>/newbot</Var> → นำ token ที่ได้มาใส่ <Var>TELEGRAM_BOT_TOKEN</Var></p>
        </Step>
      </ol>
    </details>
  );
}
