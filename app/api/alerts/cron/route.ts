import { NextRequest, NextResponse } from "next/server";
import { alertsEnv, sameSecret, storageKind } from "@/lib/alerts/env";
import { runTick } from "@/lib/alerts/tick";
import { runFxTick } from "@/lib/forex/alerts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Called every minute by an external scheduler:  GET /api/alerts/cron?key=<CRON_SECRET>
 * (or the header  Authorization: Bearer <CRON_SECRET>).
 */
async function handle(req: NextRequest) {
  const e = alertsEnv();
  if (!e.cronSecret) return NextResponse.json({ error: "ยังไม่ได้ตั้ง CRON_SECRET บน server" }, { status: 503 });
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!sameSecret(req.nextUrl.searchParams.get("key") ?? bearer, e.cronSecret)) {
    return NextResponse.json({ error: "key ไม่ถูกต้อง" }, { status: 401 });
  }
  if (!storageKind()) return NextResponse.json({ error: "ยังไม่ได้ตั้งที่เก็บข้อมูล (Upstash)" }, { status: 503 });
  // The forex watches ride on the same call (lib/forex/alerts) — a failure there never fails the crypto round
  const forex = () => runFxTick(req.nextUrl.origin).catch((err) => {
    console.error("[forex alerts] tick failed", err);
    return { error: err instanceof Error ? err.message : "tick failed" };
  });
  try {
    const tick = await runTick(req.nextUrl.origin);
    return NextResponse.json({ ok: true, ...tick, forex: await forex() });
  } catch (err) {
    console.error("[alerts] tick failed", err);
    await forex();
    return NextResponse.json({ error: err instanceof Error ? err.message : "tick failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
