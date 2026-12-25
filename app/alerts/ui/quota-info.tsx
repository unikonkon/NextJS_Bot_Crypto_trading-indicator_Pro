"use client";

import { Gauge } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { cpuPctOf, estimateQuota } from "@/lib/alerts/quota";
import type { AlertsView } from "@/lib/alerts/types";
import { unitViews } from "@/lib/alerts/units";

/** From here on the page warns */
const NEAR_FULL_PCT = 70;

const pctText = (pct: number) => (pct < 1 ? "ไม่ถึง 1%" : `ราว ${Math.round(pct)}%`);
const tone = (pct: number) => (pct >= 100 ? "text-down" : pct >= NEAR_FULL_PCT ? "text-warn" : "text-foreground");

function Row({ label, pct, limit }: { label: string; pct: number; limit: string }) {
  return (
    <li className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 px-3 py-2 sm:grid-cols-[minmax(0,1.2fr)_5.5rem_minmax(0,1.6fr)]">
      <span className="text-foreground">{label}</span>
      <b className={cn("text-right tabular-nums sm:text-left", tone(pct))}>{pctText(pct)}</b>
      <span className="col-span-2 sm:col-span-1">{limit}</span>
    </li>
  );
}

/** How much of the free plans (Vercel, Upstash, cron-job.org) the watched strategies use */
export function QuotaInfo({ watches }: { watches: AlertsView["watches"] }) {
  const active = watches.filter((w) => !w.paused);
  // Every coin of a basket is evaluated on its own
  const units = active.flatMap(unitViews);
  const q = estimateQuota(units.map((w) => w.preset.interval));
  const top = Math.max(q.cpuPct, q.commandsPct, q.invocationsPct);
  return (
    <details className="group border bg-card">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-semibold hover:bg-muted/40">
        <Gauge size={16} className="text-muted-foreground" />
        โควตาแพ็กเกจฟรี
        <span className="ml-auto text-[10px] font-normal text-muted-foreground">
          <span className={cn(top >= NEAR_FULL_PCT && tone(top))}>ใช้สูงสุด{pctText(top)}</span> · <span className="group-open:hidden">แสดง</span><span className="hidden group-open:inline">ซ่อน</span>
        </span>
      </summary>

      <div className="space-y-2 border-t px-4 py-3 text-[11px] leading-relaxed text-muted-foreground">
        <p>
          ประมาณจาก timeframe ของ {active.length} กลยุทธ์ {units.length} เหรียญที่เฝ้าอยู่ ต่อ 30 วัน · ตัวเลขจริงดูที่ Vercel → Usage และคอนโซล Upstash
        </p>
        <ul className="divide-y border">
          <Row label="Vercel · Active CPU" pct={q.cpuPct} limit="ฟรี 4 ชม. · นับ 30 วันล่าสุด" />
          <Row label="Vercel · จำนวนครั้งที่ถูกเรียก" pct={q.invocationsPct} limit="ฟรี 1,000,000 ครั้ง · นับ 30 วันล่าสุด" />
          <Row label="Upstash · คำสั่ง Redis" pct={q.commandsPct} limit="ฟรี 500,000 คำสั่ง · ต่อเดือน" />
        </ul>
        {top >= NEAR_FULL_PCT && (
          <p className="text-warn">ใกล้เต็มโควตา — ถ้าเกิน Vercel อาจพักการใช้งานราว 30 วัน ให้ลดกลยุทธ์ที่ timeframe เล็ก</p>
        )}
      </div>

      <ul className="list-disc space-y-1 border-t py-3 pl-8 pr-4 text-[11px] leading-relaxed text-muted-foreground">
        <li>
          โควตาขึ้นกับ <b className="text-foreground">timeframe ของกลยุทธ์</b> ไม่ใช่การเรียกทุกนาที — Active CPU ต่อหนึ่งกลยุทธ์หนึ่งเหรียญ:
          {" "}1m {pctText(cpuPctOf("1m"))} · 3m {pctText(cpuPctOf("3m"))} · 5m {pctText(cpuPctOf("5m"))} · 15m {pctText(cpuPctOf("15m"))} · 1h ขึ้นไป{pctText(cpuPctOf("1h"))}
        </li>
        <li>Vercel นับย้อนหลัง 30 วันแบบเลื่อนทุกวัน ไม่ได้เริ่มนับใหม่ต้นเดือน — เฝ้าชุดเดิม ตัวเลขจะคงที่ ไม่สะสม</li>
        <li>คงตัวตั้งเวลาไว้ที่ทุก 1 นาที — ตั้งห่างกว่า timeframe ที่เฝ้า จะแจ้งช้าและข้ามไม้</li>
        <li>cron-job.org ใช้ฟรี และทุก 1 นาทีคือถี่สุดที่ตั้งได้ · ถ้าเรียกล้มเหลวติดกันเกิน 25 ครั้ง งานจะถูกปิดเอง ต้องเข้าไปเปิดใหม่</li>
      </ul>
    </details>
  );
}
