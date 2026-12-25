import { cn } from "@/lib/utils";
import type { YearRow } from "@/lib/engine/backtest";
import { fmtPct, toneClass } from "../lib/format";

/** The year in plain words: how it went next to simply holding */
function verdict(y: YearRow): string {
  if (y.ret > y.hold) return y.hold >= 0 ? "ได้มากกว่า" : y.ret >= 0 ? "ไม่ขาดทุนตาม" : "เสียน้อยกว่า";
  if (y.ret < y.hold) return y.hold <= 0 ? "เสียมากกว่า" : y.ret >= 0 ? "ได้น้อยกว่า" : "ขาดทุนทั้งที่ตลาดขึ้น";
  return "เท่ากัน";
}

/** Tint of a number's cell: stronger for larger moves, so a bad year is seen before it is read */
function tint(v: number): React.CSSProperties {
  const a = Math.min(0.4, 0.06 + Math.abs(v) / 250);
  return { backgroundColor: v >= 0 ? `rgba(16,185,129,${a})` : `rgba(239,68,68,${a})` };
}

/** A test that starts in the last days of a year has a piece of it that says nothing */
const MIN_DAYS = 14;

/**
 * A result cut into calendar years next to buying and holding: one total hides that most strategies earn less than
 * holding in a rising year and are there for the falling ones. Nothing to compare inside a single year.
 */
export function YearTable({ rows: all, className }: { rows: YearRow[]; className?: string }) {
  const rows = all.filter((y) => y.days === null || y.days >= MIN_DAYS);
  if (rows.length < 2) return null;
  const down = rows.filter((y) => y.hold < 0);
  const up = rows.filter((y) => y.hold >= 0);
  const pct = (v: number) => fmtPct(v, Math.abs(v) < 10 ? 1 : 0).replace("-", "−");
  return (
    <section className={cn("space-y-1.5", className)} aria-label="ผลแยกรายปี เทียบกับถือเฉยๆ">
      <h3 className="text-xs font-semibold">แยกรายปี เทียบกับถือเฉยๆ</h3>
      <p className="text-[11px] leading-snug text-muted-foreground">
        {[
          down.length ? `ปีที่ราคาลง ${down.length} ปี ดีกว่าถือ ${down.filter((y) => y.ret > y.hold).length} ปี` : "",
          up.length ? `ปีที่ราคาขึ้น ${up.length} ปี ดีกว่าถือ ${up.filter((y) => y.ret > y.hold).length} ปี` : "",
        ].filter(Boolean).join(" · ")}
      </p>
      <table className="w-full border-separate border-spacing-y-0.5 text-xs tabular-nums">
        <thead className="text-[11px] text-muted-foreground">
          <tr>
            <th className="py-0.5 text-left font-normal">ปี</th>
            <th className="w-[22%] px-2 text-right font-normal">ถือเฉยๆ</th>
            <th className="w-[22%] px-2 text-right font-normal">วิธีนี้</th>
            <th className="w-[32%] pl-2 text-left font-normal">เทียบกัน</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((y) => (
            <tr key={y.year}>
              <th scope="row" className="whitespace-nowrap py-1.5 text-left font-medium">
                {y.year}{y.days !== null && <span className="ml-1 text-[11px] font-normal text-muted-foreground">{y.days} วัน</span>}
              </th>
              <td className="px-2 text-right" style={tint(y.hold)}><span className={toneClass(y.hold)}>{pct(y.hold)}</span></td>
              <td className="px-2 text-right font-semibold" style={tint(y.ret)}><span className={toneClass(y.ret)}>{pct(y.ret)}</span></td>
              <td className="pl-2 text-[11px] leading-tight text-muted-foreground">{verdict(y)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
