import { NextRequest, NextResponse } from "next/server";
import { alertsEnv, sameSecret, storageKind } from "@/lib/alerts/env";
import { StorageError, asWatches, kvGet, kvSet } from "@/lib/alerts/store";
import { FXK, FX_MAX_WATCHES, fxView, fxWatchBlocker, runFxTick, type FxWatch } from "@/lib/forex/alerts";
import { FxDataError, fxDataReady, fxUsage } from "@/lib/forex/twelve";
import { syncFxUsage } from "@/lib/forex/usage";
import type { BotPreset } from "@/lib/trading/presets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

class Refused extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");

/** Only the fields the evaluation uses — never whatever else the browser sends */
function cleanPreset(raw: unknown): BotPreset {
  const p = (raw ?? {}) as Partial<BotPreset>;
  if (!p.indicatorId || !p.symbol || !p.interval || typeof p.config !== "object" || !p.config) throw new Refused("ข้อมูลกลยุทธ์ไม่ครบ");
  const preset: BotPreset = {
    id: str(p.id, 40) || uid(),
    createdAt: Number(p.createdAt) || Date.now(),
    indicatorId: str(p.indicatorId, 60),
    indicatorName: str(p.indicatorName, 120),
    params: p.params && typeof p.params === "object" ? p.params : {},
    config: p.config,
    symbol: str(p.symbol, 12).toUpperCase(),
    interval: p.interval,
    backtest: p.backtest ?? null,
  };
  if (JSON.stringify(preset).length > 30_000) throw new Refused("ข้อมูลกลยุทธ์ใหญ่เกินไป");
  return preset;
}

const sameWatch = (a: FxWatch, p: BotPreset) =>
  a.preset.indicatorId === p.indicatorId && a.preset.symbol === p.symbol && a.preset.interval === p.interval
  && JSON.stringify(a.preset.params) === JSON.stringify(p.params) && JSON.stringify(a.preset.config) === JSON.stringify(p.config);

type Body = Record<string, unknown>;

async function act(action: string, body: Body, origin: string): Promise<Record<string, unknown>> {
  switch (action) {
    case "view":
      return {};
    case "watch-add": {
      const preset = cleanPreset(body.preset);
      const blocker = fxWatchBlocker({ preset });
      if (blocker) throw new Refused(blocker);
      if (!fxDataReady()) throw new Refused("ยังไม่ได้ตั้ง TWELVE_DATA_API_KEY บน server", 503);
      const watches = asWatches((await kvGet([FXK.watches]))[0]);
      if (watches.some((x) => sameWatch(x, preset))) throw new Refused("กลยุทธ์นี้เฝ้าอยู่แล้ว");
      if (watches.length >= FX_MAX_WATCHES) throw new Refused(`เฝ้าได้สูงสุด ${FX_MAX_WATCHES} กลยุทธ์ — ลบรายการที่ไม่ใช้ก่อน`);
      const watch: FxWatch = { id: uid(), createdAt: Date.now(), preset, market: "futures", paused: false };
      await kvSet(FXK.watches, [watch, ...watches]);
      // First evaluation now, so the page shows what the strategy holds (a running round is waited for briefly)
      for (let i = 0; i < 3; i++) {
        if (!(await runFxTick(origin, { only: watch.id })).busy) break;
        await sleep(2000);
      }
      return { added: watch.id };
    }
    case "watch-remove": {
      const watches = asWatches((await kvGet([FXK.watches]))[0]);
      await kvSet(FXK.watches, watches.filter((x) => x.id !== body.id));
      return {};
    }
    case "watch-pause": {
      const watches = asWatches((await kvGet([FXK.watches]))[0]);
      await kvSet(FXK.watches, watches.map((x) => (x.id === body.id ? { ...x, paused: !!body.paused } : x)));
      if (!body.paused) await runFxTick(origin, { only: str(body.id, 40) });
      return {};
    }
    case "check-now":
      return { tick: await runFxTick(origin, { force: true }) };
    case "usage": {
      // Costs one credit: the provider's own figure, which also replaces this server's count (see the view)
      const usage = await fxUsage();
      await syncFxUsage(usage);
      return { usage };
    }
    default:
      throw new Refused("ไม่รู้จักคำสั่งนี้");
  }
}

/**
 * Forex alerts:  POST /api/forex/alerts  { action, … }  with the header  x-alerts-key: <ALERTS_PASSWORD>.
 * Every action answers with the fresh view of the page. Delivery channels are managed on /alerts.
 */
export async function POST(req: NextRequest) {
  const e = alertsEnv();
  if (!e.password) return NextResponse.json({ error: "ยังไม่ได้ตั้ง ALERTS_PASSWORD บน server" }, { status: 503 });
  if (!sameSecret(req.headers.get("x-alerts-key"), e.password)) {
    await sleep(400); // slows down guessing
    return NextResponse.json({ error: "รหัสผ่านไม่ถูกต้อง" }, { status: 401 });
  }
  if (!storageKind()) return NextResponse.json({ error: "ยังไม่ได้ตั้งที่เก็บข้อมูล (Upstash) บน server" }, { status: 503 });

  const body = (await req.json().catch(() => ({}))) as Body;
  try {
    const extra = await act(str(body.action, 40), body, req.nextUrl.origin);
    return NextResponse.json({ ...extra, view: await fxView() });
  } catch (err) {
    if (err instanceof Refused) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof FxDataError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (!(err instanceof StorageError)) console.error("[forex alerts]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "ทำรายการไม่สำเร็จ" }, { status: err instanceof StorageError ? 503 : 500 });
  }
}
