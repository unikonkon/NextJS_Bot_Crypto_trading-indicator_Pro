"use client";

import { CaretRight, Check } from "@phosphor-icons/react";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import type { KlineData } from "@/lib/types/kline";
import type { MonthResult } from "../lib/months";
import { MONTHS_COUNT, MONTHS_HOLD } from "../lib/months-data";
import { STYLE_GROUPS, STYLES } from "../lib/styles";
import type { Preview } from "../lib/use-previews";
import { WINS_COINS, WINS_PERIOD } from "../lib/coin-wins";
import { MonthBars } from "./month-bars";
import { TradePicture } from "./trade-picture";
import { CoinWins, EquitySpark, PreviewNumbers, shortPct } from "./try-parts";
import { StyleIcon } from "./style-icon";

/** The styles as picture cards, each with its result on the open chart under the current settings */
export function StyleShelf({ open, onClose, current, currentPreview, previews, wins, months, klines, where, onPick, onAll, allCount }: {
  open: boolean;
  onClose: () => void;
  current: string;
  currentPreview: Preview | null;
  /** Result per style id (missing = being tested) */
  previews: Record<string, Preview | undefined>;
  /** Coins out of 20 with a profit, per style id (null = not worked out for these settings) */
  wins: Record<string, number | null>;
  /** Average rising / flat / falling month, per style id (null = not worked out for these settings) */
  months: Record<string, MonthResult | null>;
  /** Bars of the open chart, to draw the best and the worst trade on */
  klines: KlineData[];
  /** "BTCUSDT · 4h · 2 ปี" */
  where: string;
  onPick: (id: string) => void;
  /** The full list of indicators */
  onAll: () => void;
  allCount: number;
}) {
  const hasMonths = Object.values(months).some(Boolean);
  return (
    <Sheet open={open} onClose={onClose} title="เลือกสไตล์การเทรด" description={`ผลของแต่ละสไตล์บน ${where} ด้วยค่าที่ตั้งอยู่ตอนนี้`}
      footer={(
        <button type="button" onClick={onAll} className="flex h-11 w-full items-center justify-center gap-1.5 rounded-xl border text-sm font-medium hover:bg-muted/50">
          ดู indicator ทั้งหมด {allCount} ตัว <CaretRight size={14} />
        </button>
      )}>
      <div className="space-y-5 px-4 py-4">
        <details className="rounded-xl border px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          <summary className="cursor-pointer font-medium text-foreground">วิธีอ่านการ์ด</summary>
          <ul className="mt-1.5 list-disc space-y-1 pl-4">
            <li>ภาพคือไม้จริงบนกราฟที่เปิดอยู่: ซ้ายได้มากสุด ขวาเสียมากสุด สามเหลี่ยม = เปิดไม้ วงกลม = ปิดไม้</li>
            {hasMonths && (
              <li>
                สามช่องล่าง = ได้หรือเสียเฉลี่ยต่อเดือนของ 20 เหรียญ ในเดือนที่ราคาขึ้นเกิน 10% ({MONTHS_COUNT[0]} เดือน) ขยับไม่ถึง 10% ({MONTHS_COUNT[1]}) และลงเกิน 10% ({MONTHS_COUNT[2]})
                {" "}ถ้าถือเหรียญเฉยๆ ได้ {MONTHS_HOLD.map((v) => shortPct(v)).join(" / ")} คิดแบบไม่ตั้งจุดตัดขาดทุน ลงเงินเต็มจำนวน หักค่าธรรมเนียมและราคาเลื่อนแล้ว
              </li>
            )}
          </ul>
        </details>
        {STYLE_GROUPS.map((g) => (
          <section key={g.id} aria-label={g.label}>
            <h3 className="mb-2 text-sm font-semibold">{g.label} <span className="ml-1 text-xs font-normal text-muted-foreground">{g.hint}</span></h3>
            <ul className="space-y-2">
              {STYLES.filter((s) => s.group === g.id).map((s) => {
                const active = s.id === current;
                const p = active ? currentPreview ?? undefined : previews[s.id];
                return (
                  <li key={s.id}>
                    <button type="button" onClick={() => onPick(s.id)} aria-pressed={active}
                      className={cn("w-full rounded-xl border bg-card p-3 text-left transition-colors hover:border-primary", active && "border-primary ring-1 ring-primary")}>
                      <span className="flex items-start gap-3">
                        <StyleIcon style={s} className="h-9 w-16" />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-start gap-1 text-sm font-semibold leading-snug">{s.name}{active && <Check size={14} weight="bold" className="mt-0.5 shrink-0 text-primary" />}</span>
                          <span className="block text-[11px] text-muted-foreground">{s.tag}</span>
                        </span>
                        <span className="shrink-0 text-right"><PreviewNumbers p={p} detail /><CoinWins n={wins[s.id] ?? null} className="mt-1" /></span>
                      </span>
                      <span className="mt-2 flex items-end gap-3">
                        <span className="min-w-0 flex-1 space-y-0.5 text-xs leading-snug text-muted-foreground">
                          <span className="block"><b className="font-semibold text-foreground">เข้า</b> {s.enter}</span>
                          <span className="block"><b className="font-semibold text-foreground">ออก</b> {s.leave}</span>
                        </span>
                        <EquitySpark values={p?.spark} />
                      </span>
                      {p?.ends && (
                        <span className="mt-2 grid grid-cols-2 gap-1.5">
                          <TradePicture klines={klines} trade={p.ends.best} label="ไม้ดีสุด" />
                          <TradePicture klines={klines} trade={p.ends.worst} label="ไม้แย่สุด" />
                        </span>
                      )}
                      {months[s.id] && <span className="mt-1.5 block"><MonthBars m={months[s.id]!} /></span>}
                      <span className="mt-1.5 block text-xs leading-snug text-muted-foreground">
                        เหมาะกับ {s.good} · ระวัง {s.bad}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        <p className="text-xs leading-relaxed text-muted-foreground">ตัวเลขคือผลย้อนหลังหลังหักค่าธรรมเนียม ไม่ได้บอกว่าต่อไปจะได้เท่านี้ สไตล์ที่ดีบนเหรียญเดียวอาจไม่ดีบนเหรียญอื่น</p>
        {Object.values(wins).some((n) => n !== null) && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            กำไรกี่เหรียญจาก 20 = คำนวณไว้ล่วงหน้าด้วยค่าที่ตั้งอยู่ตอนนี้ ย้อนหลัง {WINS_PERIOD} ({WINS_COINS.join(" ")}) ทุกตัวเป็นเหรียญที่ยังอยู่มาถึงวันนี้ ผลจึงมักดูดีกว่าความจริง
          </p>
        )}
      </div>
    </Sheet>
  );
}
