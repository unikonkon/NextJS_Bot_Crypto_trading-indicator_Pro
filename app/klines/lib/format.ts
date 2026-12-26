export function fmtPrice(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  if (n >= 1) return n.toFixed(4);
  return n.toPrecision(4);
}

export function fmtPct(n: number, dec = 2, sign = true): string {
  if (n === Infinity) return "∞";
  if (!Number.isFinite(n)) return "—";
  return `${sign && n > 0 ? "+" : ""}${n.toFixed(dec)}%`;
}

export function fmtNum(n: number, dec = 2): string {
  if (n === Infinity) return "∞";
  if (!Number.isFinite(n)) return "—";
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(2)}K`;
  return n.toFixed(dec);
}

const MONTHS_TH = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];

/** For the charts' own date labels: Thai months, but the same A.D. years as the rest of the app (plain "th-TH" writes พ.ศ.) */
export const CHART_LOCALE = "th-TH-u-ca-gregory";

const two = (n: number) => String(n).padStart(2, "0");

/** Local time: "12 มี.ค., 07:00", with the year "12 มี.ค. 24, 07:00" */
export function fmtDate(ts: number, withYear = false): string {
  const d = new Date(ts);
  const day = withYear ? fmtDay(ts) : `${two(d.getDate())} ${MONTHS_TH[d.getMonth()]}`;
  return `${day}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** Length of a time span: "45 วัน", "1.5 ปี" */
export function fmtDays(ms: number): string {
  const d = Math.round(ms / 86_400_000);
  return d >= 360 ? `${(d / 365).toFixed(d % 365 < 5 || d % 365 > 360 ? 0 : 1)} ปี` : `${d} วัน`;
}

/** The same in the unit that reads easiest: "17 ชั่วโมง", "9 วัน", "6 สัปดาห์", "8 เดือน", "2 ปี 3 เดือน" */
export function fmtSpan(ms: number): string {
  const d = ms / 86_400_000;
  if (d < 2) return `${Math.max(1, Math.round(ms / 3_600_000))} ชั่วโมง`;
  if (d < 14) return `${Math.round(d)} วัน`;
  if (d < 60) return `${Math.round(d / 7)} สัปดาห์`;
  const months = Math.round(d / 30.4375);
  if (months < 12) return `${months} เดือน`;
  return `${Math.floor(months / 12)} ปี${months % 12 ? ` ${months % 12} เดือน` : ""}`;
}

/** Storage size: "850 KB", "4.1 MB", "119.6 GB" */
export function fmtBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e11 ? 0 : 1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}

/** Day only: "12 มี.ค. 24" */
export function fmtDay(ts: number): string {
  const d = new Date(ts);
  return `${two(d.getDate())} ${MONTHS_TH[d.getMonth()]} ${two(d.getFullYear() % 100)}`;
}

export function toneClass(v: number): string {
  return v > 0 ? "text-up" : v < 0 ? "text-down" : "text-muted-foreground";
}

export const EXIT_REASON_LABEL: Record<string, string> = {
  signal: "ออกตามสัญญาณ",
  stopLoss: "Stop Loss",
  takeProfit: "Take Profit",
  trailing: "Trailing Stop",
  liquidation: "เงินหมด",
  end: "ปิดท้ายข้อมูล",
};
