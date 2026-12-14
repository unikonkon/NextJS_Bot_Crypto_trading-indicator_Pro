import { NextRequest, NextResponse } from "next/server";
import { alertsEnv, sameSecret } from "@/lib/alerts/env";
import { FX_BASE, FX_PAGE, type FxBaseTf } from "@/lib/forex/bars";
import { fxPair } from "@/lib/forex/pairs";
import { FxDataError, fxPage } from "@/lib/forex/twelve";
import { settleFxCredits } from "@/lib/forex/usage";

export const dynamic = "force-dynamic";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One page of forex candles:  GET /api/forex?pair=EURUSD&tf=1h&limit=5000[&end=<ms>]
 * with the header  x-alerts-key: <ALERTS_PASSWORD>  — every call spends a credit of the data key, which the
 * forex alerts live on, so the route is not open to the public.
 *
 * Answers { rows: [openTime, open, high, low, close][], oldest, more, creditsLeft, usage }: market hours only,
 * oldest first, times in ms (UTC); `usage` is today's count of spent credits (null when it could not be
 * kept). Larger timeframes are built from the 1h candles by lib/forex/bars.
 */
export async function GET(req: NextRequest) {
  const e = alertsEnv();
  if (!e.password) return NextResponse.json({ error: "ยังไม่ได้ตั้ง ALERTS_PASSWORD บน server" }, { status: 503 });
  if (!sameSecret(req.headers.get("x-alerts-key"), e.password)) {
    await sleep(400); // slows down guessing
    return NextResponse.json({ error: "รหัสผ่านไม่ถูกต้อง" }, { status: 401 });
  }

  const q = req.nextUrl.searchParams;
  const pair = fxPair(q.get("pair"));
  const tf = q.get("tf") as FxBaseTf;
  if (!pair) return NextResponse.json({ error: "ไม่รู้จักคู่เงินนี้" }, { status: 400 });
  if (!(tf in FX_BASE) || FX_BASE[tf].factor !== 1) return NextResponse.json({ error: "timeframe ที่ขอได้: 5m, 15m, 30m, 1h" }, { status: 400 });
  const limit = Math.max(1, Math.min(FX_PAGE, Number(q.get("limit")) || FX_PAGE));
  const end = q.get("end") ? Number(q.get("end")) : undefined;
  if (end !== undefined && !(end > 0)) return NextResponse.json({ error: "end ไม่ถูกต้อง" }, { status: 400 });

  try {
    const page = await fxPage(pair, tf, limit, end);
    return NextResponse.json({ ...page, usage: await settleFxCredits() }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    await settleFxCredits();
    if (err instanceof FxDataError) return NextResponse.json({ error: err.message, limit: err.limit }, { status: err.status });
    console.error("[forex]", err);
    return NextResponse.json({ error: "โหลดข้อมูล forex ไม่สำเร็จ" }, { status: 500 });
  }
}
