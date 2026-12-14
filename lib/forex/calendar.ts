/**
 * The forex trading week. Pure — shared by the server and the pages.
 *
 * The market opens on Sunday 17:00 New York time and closes on Friday 17:00 New York time; a trading day
 * runs from 17:00 to 17:00 New York. Everything here uses the "FX clock" = New York time + 7 hours
 * (UTC+2 in winter, UTC+3 during US daylight saving), on which a trading day is simply 00:00 → 24:00 and
 * the market is open Monday 00:00 → Saturday 00:00. Bank holidays (25 Dec, 1 Jan) are not modelled.
 */
const H = 3_600_000;
const DAY = 24 * H;
const WEEK = 7 * DAY;
/** 1970-01-05 was a Monday */
const MONDAY0 = 4 * DAY;

/** 00:00 UTC of the n-th Sunday (1-based) of a month */
function nthSunday(year: number, month: number, n: number): number {
  const first = Date.UTC(year, month, 1);
  return first + (((7 - new Date(first).getUTCDay()) % 7) + (n - 1) * 7) * DAY;
}

const dstCache = new Map<number, [number, number]>();
/** US daylight saving: second Sunday of March 02:00 EST → first Sunday of November 02:00 EDT */
function dstRange(year: number): [number, number] {
  let r = dstCache.get(year);
  if (!r) dstCache.set(year, (r = [nthSunday(year, 2, 2) + 7 * H, nthSunday(year, 10, 1) + 6 * H]));
  return r;
}

/** FX clock − UTC at this moment, in ms */
export function fxShiftMs(ms: number): number {
  const [start, end] = dstRange(new Date(ms).getUTCFullYear());
  return (ms >= start && ms < end ? 3 : 2) * H;
}

/** Real time → FX clock (read it with the getUTC* methods) */
export const toFxClock = (ms: number) => ms + fxShiftMs(ms);

/** FX clock → real time */
export function fromFxClock(clock: number): number {
  const winter = clock - 2 * H;
  return fxShiftMs(winter) === 2 * H ? winter : clock - 3 * H;
}

export function isFxOpen(ms: number): boolean {
  const day = new Date(toFxClock(ms)).getUTCDay();
  return day >= 1 && day <= 5;
}

/** This moment when the market is open, else the next Monday 00:00 on the FX clock */
export function nextFxOpen(ms: number): number {
  if (isFxOpen(ms)) return ms;
  const clock = toFxClock(ms);
  const day = new Date(clock).getUTCDay();
  return fromFxClock(Math.floor(clock / DAY) * DAY + (day === 6 ? 2 : 1) * DAY);
}

/** The bar of `tfMinutes` that holds this moment: its open and its end, in real time */
export function fxBucket(ms: number, tfMinutes: number): { open: number; end: number } {
  const clock = toFxClock(ms);
  const tfMs = tfMinutes * 60_000;
  const start = tfMs >= WEEK ? Math.floor((clock - MONDAY0) / WEEK) * WEEK + MONDAY0 : Math.floor(clock / tfMs) * tfMs;
  // A week of trading ends on Saturday 00:00, not on the next Monday
  const end = tfMs >= WEEK ? start + 5 * DAY : start + tfMs;
  return { open: fromFxClock(start), end: fromFxClock(end) };
}

/**
 * Trading-day rollovers (17:00 New York) between two moments, weighted the way swap is charged:
 * one per night, three on Wednesday's close (it carries the weekend).
 */
export function swapNights(from: number, to: number): number {
  if (!(to > from)) return 0;
  let nights = 0;
  // Rollovers are the FX-clock midnights after `from`, up to and including `to`
  let clock = (Math.floor(toFxClock(from) / DAY) + 1) * DAY;
  const last = toFxClock(to);
  for (; clock <= last; clock += DAY) {
    const day = new Date(clock).getUTCDay(); // the day that begins: 4 = Thursday → Wednesday just closed
    if (day === 0 || day === 1) continue; // Saturday → Sunday and Sunday → Monday: market closed
    nights += day === 4 ? 3 : 1;
  }
  return nights;
}
