"use client";

import type { ReactNode } from "react";
import { Cloud, Database, DeviceMobile } from "@phosphor-icons/react";
import { MAX_PRESETS } from "@/lib/trading/presets";
import { MAX_ALL_COINS, MAX_DEVICES, MAX_LOG, MAX_WATCHES, type ServerStatus } from "@/lib/alerts/types";

function Limit({ label, max, then }: { label: string; max: string; then: string }) {
  return (
    <li className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 px-3 py-2 sm:grid-cols-[minmax(0,1.2fr)_4.5rem_minmax(0,1.6fr)]">
      <span className="text-foreground">{label}</span>
      <b className="text-right tabular-nums text-foreground sm:text-left">{max}</b>
      <span className="col-span-2 sm:col-span-1">{then}</span>
    </li>
  );
}

function Place({ icon, title, children }: { icon: ReactNode; title: ReactNode; children: ReactNode }) {
  return (
    <div className="flex gap-2.5">
      <span className="mt-px shrink-0 text-muted-foreground">{icon}</span>
      <div className="min-w-0 space-y-0.5">
        <p className="font-semibold text-foreground">{title}</p>
        {children}
      </div>
    </div>
  );
}

/** Where the alert data lives and how much of it is kept */
export function StorageInfo({ storage }: { storage: ServerStatus["storage"] }) {
  return (
    <details className="group border bg-card">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-semibold hover:bg-muted/40">
        <Database size={16} className="text-muted-foreground" />
        ข้อมูลเก็บที่ไหน · เก็บได้เท่าไร
        <span className="ml-auto text-[10px] font-normal text-muted-foreground"><span className="group-open:hidden">แสดง</span><span className="hidden group-open:inline">ซ่อน</span></span>
      </summary>

      <div className="space-y-3 border-t px-4 py-3 text-[11px] leading-relaxed text-muted-foreground">
        <Place icon={<Cloud size={15} />} title={storage === "file" ? "บน server · ไฟล์ชั่วคราว (โหมดพัฒนา)" : "บน server · Upstash Redis"}>
          <p>กลยุทธ์ที่ให้ server เฝ้า และสถานะล่าสุดของแต่ละกลยุทธ์ · แจ้งเตือนล่าสุด · ช่องทางรับแจ้งเตือน (เครื่อง Web Push, Telegram)</p>
          <p>ทุกเครื่องที่ใส่รหัสผ่านเห็นข้อมูลชุดเดียวกัน</p>
          {storage === "file" && <p className="text-warn">ข้อมูลอยู่ในโฟลเดอร์ temp ของเครื่องที่รัน server — บน Vercel ต้องตั้ง Upstash</p>}
        </Place>
        <Place icon={<DeviceMobile size={15} />} title="ในเบราว์เซอร์เครื่องนี้">
          <p>รายการ “เพิ่มจากกลยุทธ์ที่ทดสอบแล้ว” — เครื่องอื่นไม่เห็น และใช้รายการเดียวกับแท็บบอท</p>
        </Place>
      </div>

      <div className="border-t px-4 py-3 text-[11px] leading-relaxed text-muted-foreground">
        <p className="mb-1.5 font-semibold text-foreground">เก็บได้สูงสุด</p>
        <ul className="divide-y border">
          <Limit label="กลยุทธ์ที่ให้ server เฝ้า" max={`${MAX_WATCHES}`} then="เพิ่มไม่ได้ — ลบรายการที่ไม่ใช้ก่อน" />
          <Limit label="เหรียญที่เฝ้ารวมทุกกลยุทธ์" max={`${MAX_ALL_COINS}`} then="เพิ่มไม่ได้ — ลดเหรียญหรือลบชุดที่ไม่ใช้ก่อน" />
          <Limit label="แจ้งเตือนล่าสุด" max={`${MAX_LOG}`} then="ใหม่สุดอยู่บน รายการเก่าเกินนี้ถูกลบอัตโนมัติ" />
          <Limit label="เครื่องที่รับ Web Push" max={`${MAX_DEVICES}`} then="เพิ่มไม่ได้ — ลบเครื่องเก่าก่อน" />
          <Limit label="แชท Telegram" max={`${MAX_DEVICES}`} then="แชทที่เก่าที่สุดหลุดออก" />
          <Limit label="กลยุทธ์ที่ทดสอบแล้ว (ในเครื่อง)" max={`${MAX_PRESETS}`} then="ชุดที่เก่าที่สุดหลุดออก" />
        </ul>
      </div>
    </details>
  );
}
