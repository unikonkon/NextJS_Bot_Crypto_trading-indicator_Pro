"use client";

import type { ReactNode } from "react";
import { ArrowSquareOut, BellRinging, CheckCircle, CircleNotch, DeviceMobile, PaperPlaneTilt, TelegramLogo, Trash } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Notice, Section } from "@/app/trading/Binance/ui/parts";
import type { AlertsView, Delivery, ServerStatus } from "@/lib/alerts/types";
import type { PushSupport } from "../lib/client";

export interface ChannelActions {
  enablePush: () => void;
  disablePush: () => void;
  removeDevice: (id: string) => void;
  testDevice: () => void;
  testAll: () => void;
  linkTelegram: () => void;
  checkTelegram: () => void;
  cancelTelegram: () => void;
  removeChat: (id: number) => void;
}

export function deliveryText(d: Delivery): string {
  if (!d.push && !d.telegram && !d.failed) return "ยังไม่มีช่องทางรับ";
  const parts = [d.push ? `เครื่อง ${d.push}` : "", d.telegram ? `Telegram ${d.telegram}` : "", d.failed ? `ไม่สำเร็จ ${d.failed}` : ""].filter(Boolean);
  return `ส่งถึง ${parts.join(" · ")}`;
}

function Row({ icon, title, sub, children }: { icon: ReactNode; title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
      <span className="shrink-0 text-muted-foreground">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium">{title}</p>
        {sub && <p className="text-[10px] leading-snug text-muted-foreground">{sub}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">{children}</div>
    </div>
  );
}

export function ChannelsSection({ status, view, support, permission, busy, tgLink, testResult, act }: {
  status: ServerStatus;
  view: AlertsView;
  support: PushSupport;
  permission: NotificationPermission | null;
  /** Id of the action in progress */
  busy: string | null;
  /** Telegram link waiting for the user to press Start */
  tgLink: { url: string } | null;
  testResult: Delivery | null;
  act: ChannelActions;
}) {
  const here = view.devices.find((d) => d.current);
  const others = view.devices.filter((d) => !d.current);
  const count = view.devices.length + view.telegram.length;
  const spin = (id: string, icon: ReactNode) => (busy === id ? <CircleNotch size={12} className="animate-spin" /> : icon);

  return (
    <Section step={1} done={count > 0} title="ช่องทางรับแจ้งเตือน"
      desc="เปิดได้หลายช่องทางพร้อมกัน — ทุกสัญญาณส่งไปทุกช่องทางที่เปิดไว้">
      <div className="space-y-4">
        {/* ── This device ── */}
        <div>
          <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold"><BellRinging size={13} /> แจ้งเตือนเข้าเครื่อง (Web Push)</p>
          {!status.push ? (
            <Notice tone="warn">server ยังไม่ได้ตั้งคีย์ Web Push — ดู “ตั้งค่า server” ข้อ 4</Notice>
          ) : (
            <div className="divide-y border">
              {support === "ios-browser" ? (
                <div className="p-3">
                  <Notice tone="info" title="บน iPhone ต้องเปิดจากไอคอนบนหน้าจอโฮม">
                    <ol className="list-decimal space-y-0.5 pl-4">
                      <li>เปิดเว็บนี้ใน Safari → กดปุ่มแชร์ → “เพิ่มไปยังหน้าจอโฮม”</li>
                      <li>เปิดแอปจากไอคอนที่ได้ แล้วกลับมาหน้านี้เพื่อกดเปิดรับแจ้งเตือน</li>
                    </ol>
                    <p>ต้องเป็น iOS 16.4 ขึ้นไป</p>
                  </Notice>
                </div>
              ) : support === "unsupported" ? (
                <div className="p-3"><Notice tone="warn">เครื่องหรือเบราว์เซอร์นี้รับ Web Push ไม่ได้ (iPhone ต้องเป็น iOS 16.4 ขึ้นไป) — ใช้ Telegram แทนได้</Notice></div>
              ) : here ? (
                <Row icon={<CheckCircle size={18} weight="fill" className="text-up" />} title="เครื่องนี้เปิดรับแล้ว" sub={here.label}>
                  <Button variant="outline" size="sm" onClick={act.testDevice} disabled={!!busy}>{spin("test-device", <PaperPlaneTilt size={12} />)} ทดสอบ</Button>
                  <Button variant="ghost" size="sm" onClick={act.disablePush} disabled={!!busy}>{spin("push", null)} ปิด</Button>
                </Row>
              ) : (
                <Row icon={<DeviceMobile size={18} />} title="เครื่องนี้ยังไม่ได้เปิดรับ"
                  sub={permission === "denied" ? <span className="text-warn">เครื่องนี้บล็อกการแจ้งเตือนของแอปอยู่ — เปิดที่การตั้งค่าของเครื่องก่อน</span> : "กดแล้วเครื่องจะถามสิทธิ์แจ้งเตือน ให้กด “อนุญาต”"}>
                  <Button size="sm" onClick={act.enablePush} disabled={!!busy || permission === "denied"}>{spin("push", <BellRinging size={12} />)} เปิดรับแจ้งเตือน</Button>
                </Row>
              )}
              {others.map((d) => (
                <Row key={d.id} icon={<DeviceMobile size={18} />} title={d.label}
                  sub={`เครื่องอื่น · เปิดเมื่อ ${new Date(d.addedAt).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "2-digit" })}`}>
                  <Button variant="ghost" size="icon-sm" aria-label={`ลบ ${d.label}`} onClick={() => act.removeDevice(d.id)} disabled={!!busy}><Trash size={13} /></Button>
                </Row>
              ))}
            </div>
          )}
        </div>

        {/* ── Telegram ── */}
        <div>
          <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold"><TelegramLogo size={13} /> Telegram</p>
          {!status.telegram ? (
            <Notice tone="info">server ยังไม่ได้ตั้งบอท Telegram — ดู “ตั้งค่า server” ข้อ 5 (ไม่บังคับ ถ้าใช้แจ้งเตือนเข้าเครื่องอยู่แล้ว)</Notice>
          ) : (
            <div className="divide-y border">
              {view.telegram.map((c) => (
                <Row key={c.id} icon={<CheckCircle size={18} weight="fill" className="text-up" />} title={c.name} sub={view.telegramBot ? `ผ่านบอท @${view.telegramBot}` : undefined}>
                  <Button variant="ghost" size="icon-sm" aria-label={`เลิกส่งให้ ${c.name}`} onClick={() => act.removeChat(c.id)} disabled={!!busy}><Trash size={13} /></Button>
                </Row>
              ))}
              {tgLink ? (
                <div className="space-y-2 p-3">
                  <p className="text-[11px] leading-relaxed">เปิด Telegram แล้วกด <b>Start</b> ในแชตของบอท — หน้านี้จะเชื่อมให้เองภายในไม่กี่วินาที</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <a href={tgLink.url} target="_blank" rel="noreferrer"
                      className="inline-flex h-8 items-center gap-1.5 bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90">
                      <ArrowSquareOut size={13} /> เปิด Telegram
                    </a>
                    <Button variant="outline" size="sm" onClick={act.checkTelegram} disabled={!!busy}>{spin("tg-check", null)} กด Start แล้ว ตรวจอีกครั้ง</Button>
                    <Button variant="ghost" size="sm" onClick={act.cancelTelegram}>ยกเลิก</Button>
                    <span className="flex items-center gap-1 text-[10px] text-muted-foreground"><CircleNotch size={11} className="animate-spin" /> รอการกด Start…</span>
                  </div>
                </div>
              ) : (
                <Row icon={<TelegramLogo size={18} />} title={view.telegram.length ? "เพิ่มแชตอื่น" : "ยังไม่ได้เชื่อม"}
                  sub="เชื่อมได้ทั้งแชตส่วนตัวและกลุ่ม (เพิ่มบอทเข้ากลุ่มก่อน)">
                  <Button size="sm" variant={view.telegram.length ? "outline" : "default"} onClick={act.linkTelegram} disabled={!!busy}>{spin("tg", <TelegramLogo size={12} />)} เชื่อม Telegram</Button>
                </Row>
              )}
            </div>
          )}
        </div>

        {count > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            <Button variant="outline" size="sm" onClick={act.testAll} disabled={!!busy}>{spin("test", <PaperPlaneTilt size={12} />)} ส่งแจ้งเตือนทดสอบทุกช่องทาง</Button>
            {testResult && <span className={testResult.failed ? "text-[11px] text-warn" : "text-[11px] text-up"}>{deliveryText(testResult)}</span>}
          </div>
        )}
      </div>
    </Section>
  );
}
