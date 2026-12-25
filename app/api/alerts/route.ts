import { NextRequest, NextResponse } from "next/server";
import { alertsEnv, sameSecret, serverStatus, storageKind } from "@/lib/alerts/env";
import { HOLD_ID, HOLD_NAME, readHold, sameHold, type BtcHold } from "@/lib/btc-hold";
import { BTC_FILTER, DEFAULT_CONFIG } from "@/lib/engine/types";
import { watchBlocker } from "@/lib/alerts/evaluate";
import { deliver } from "@/lib/alerts/notify";
import { K, StorageError, appendLog, asChannels, asLog, asStates, asWatches, kvGet, kvSet, loadChannels } from "@/lib/alerts/store";
import { tgBotName, tgFindStart, tgSend } from "@/lib/alerts/telegram";
import { runTick } from "@/lib/alerts/tick";
import { estimateQuota } from "@/lib/alerts/quota";
import { coinsOf, sameCoins, unitsOf } from "@/lib/alerts/units";
import { MAX_ALL_COINS, MAX_DEVICES, MAX_WATCHES, MAX_WATCH_COINS, type AlertMarket, type AlertWatch, type AlertsView, type Channels } from "@/lib/alerts/types";
import type { BotPreset } from "@/lib/trading/presets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** What is configured — no secrets, no login */
export function GET() {
  return NextResponse.json(serverStatus());
}

class Refused extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
/** Free CPU all watches together may reach when a basket is added */
const BASKET_CPU_PCT = 80;
const LINK_TTL_MS = 15 * 60_000;

async function view(endpoint: string): Promise<AlertsView> {
  const [w, s, c, l, t] = await kvGet([K.watches, K.state, K.channels, K.log, K.tick]);
  const states = asStates(s);
  const ch = asChannels(c);
  const tick = t as AlertsView["tick"];
  return {
    watches: asWatches(w).map((x) => ({
      ...x, state: states[x.id] ?? null,
      ...(x.coins?.length ? { coinStates: Object.fromEntries(unitsOf(x).map((u) => [u.preset.symbol, states[u.id] ?? null])) } : {}),
    })),
    devices: ch.push.map((d) => ({ id: d.id, label: d.label, addedAt: d.addedAt, current: !!endpoint && d.endpoint === endpoint })),
    telegram: ch.telegram,
    telegramBot: ch.bot,
    log: asLog(l),
    tick: tick && typeof tick.at === "number" ? tick : null,
    now: Date.now(),
  };
}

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
    symbol: str(p.symbol, 20).toUpperCase(),
    interval: p.interval,
    backtest: p.backtest ?? null,
  };
  if (JSON.stringify(preset).length > 30_000) throw new Refused("ข้อมูลกลยุทธ์ใหญ่เกินไป");
  return preset;
}

/** The rule "hold the set while BTC is above its line" in the shape of a watch: a stand-in strategy on BTC's daily candles */
const holdPreset = (hold: BtcHold): BotPreset => ({
  id: uid(), createdAt: Date.now(), indicatorId: HOLD_ID, indicatorName: HOLD_NAME, params: { length: hold.length }, config: DEFAULT_CONFIG,
  symbol: BTC_FILTER.symbol, interval: BTC_FILTER.interval, backtest: null,
});

/** Pairs to follow together: valid, each once — one pair or none is not a basket */
function cleanCoins(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const coins = [...new Set(raw.map((c) => str(c, 20).toUpperCase()).filter((c) => /^[A-Z0-9]{5,20}$/.test(c)))];
  if (coins.length > MAX_WATCH_COINS) throw new Refused(`หนึ่งชุดเฝ้าได้สูงสุด ${MAX_WATCH_COINS} เหรียญ`);
  return coins.length > 1 ? coins : undefined;
}

const sameWatch = (a: AlertWatch, preset: BotPreset, market: AlertMarket, coins: string[]) =>
  a.market === market && a.preset.indicatorId === preset.indicatorId && sameCoins(coinsOf(a), coins) && a.preset.interval === preset.interval
  && JSON.stringify(a.preset.params) === JSON.stringify(preset.params) && JSON.stringify(a.preset.config) === JSON.stringify(preset.config);

async function saveChannels(change: (c: Channels) => Channels): Promise<Channels> {
  const next = change(await loadChannels());
  await kvSet(K.channels, next);
  return next;
}

type Body = Record<string, unknown>;

async function act(action: string, body: Body, origin: string): Promise<Record<string, unknown>> {
  switch (action) {
    case "view":
      return {};

    // ─── Watches ───────────────────────────────────────────
    case "watch-add": {
      const asked = body.btcHold as { length?: unknown; coins?: unknown } | undefined;
      const btcHold = asked ? readHold(asked.length, asked.coins, MAX_WATCH_COINS) : null;
      if (asked && !btcHold) throw new Refused("กฎถือทั้งชุดนี้ไม่ถูกต้อง");
      const market: AlertMarket = !btcHold && body.market === "futures" ? "futures" : "spot";
      const preset = btcHold ? holdPreset(btcHold) : cleanPreset(body.preset);
      const blocker = watchBlocker({ preset, market, ...(btcHold ? { btcHold } : {}) });
      if (blocker) throw new Refused(blocker);
      const watches = asWatches((await kvGet([K.watches]))[0]);
      const basket = btcHold ? undefined : cleanCoins((body.preset as Partial<BotPreset>).coins);
      if (basket && !basket.includes(preset.symbol)) preset.symbol = basket[0];
      const coins = basket ?? [preset.symbol];
      if (watches.some((x) => (btcHold ? !!x.btcHold && sameHold(x.btcHold, btcHold) : sameWatch(x, preset, market, coins)))) throw new Refused("กลยุทธ์นี้เฝ้าอยู่แล้ว");
      if (watches.length >= MAX_WATCHES) throw new Refused(`เฝ้าได้สูงสุด ${MAX_WATCHES} กลยุทธ์ — ลบรายการที่ไม่ใช้ก่อน`);
      const others = watches.flatMap(unitsOf);
      if (others.length + coins.length > MAX_ALL_COINS) throw new Refused(`เฝ้ารวมได้สูงสุด ${MAX_ALL_COINS} เหรียญ ตอนนี้เฝ้าอยู่ ${others.length} เหรียญ ลบรายการที่ไม่ใช้ หรือลดเหรียญในชุดนี้ก่อน`);
      if (basket) {
        // A basket multiplies the work: never let one tap use up the free plan (it would stop the whole site)
        const cpu = estimateQuota([...others.filter((x) => !x.paused).map((x) => x.preset.interval), ...basket.map(() => preset.interval)]).cpuPct;
        if (cpu > BASKET_CPU_PCT) throw new Refused(`ชุดนี้จะทำให้ใช้โควตาฟรีของ Vercel ราว ${Math.round(cpu)}% เลือกแท่งที่ใหญ่ขึ้น หรือลดจำนวนเหรียญ`);
      }
      const watch: AlertWatch = { id: uid(), createdAt: Date.now(), preset, market, paused: false, ...(basket ? { coins: basket } : {}), ...(btcHold ? { btcHold } : {}) };
      await kvSet(K.watches, [watch, ...watches]);
      // First evaluation now, so the page shows what the strategy holds (a running round is waited for briefly)
      for (let i = 0; i < 3; i++) {
        if (!(await runTick(origin, { only: watch.id })).busy) break;
        await sleep(2000);
      }
      return { added: watch.id };
    }
    case "watch-remove": {
      const watches = asWatches((await kvGet([K.watches]))[0]);
      await kvSet(K.watches, watches.filter((x) => x.id !== body.id));
      return {};
    }
    case "watch-coin-remove": {
      // One coin out of a basket (delisted, or not wanted any more); the last one takes the basket with it
      const watches = asWatches((await kvGet([K.watches]))[0]);
      await kvSet(K.watches, watches.flatMap((x) => {
        if (x.id !== body.id || !x.coins) return [x];
        const coins = x.coins.filter((c) => c !== body.symbol);
        return coins.length ? [{ ...x, coins, preset: { ...x.preset, symbol: coins.includes(x.preset.symbol) ? x.preset.symbol : coins[0] } }] : [];
      }));
      return {};
    }
    case "watch-pause": {
      const watches = asWatches((await kvGet([K.watches]))[0]);
      await kvSet(K.watches, watches.map((x) => (x.id === body.id ? { ...x, paused: !!body.paused } : x)));
      if (!body.paused) await runTick(origin, { only: str(body.id, 40) });
      return {};
    }
    case "check-now":
      return { tick: await runTick(origin, { force: true }) };

    // ─── Web Push ──────────────────────────────────────────
    case "push-subscribe": {
      const sub = (body.subscription ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
      const endpoint = str(sub.endpoint, 1000);
      const p256dh = str(sub.keys?.p256dh, 300);
      const auth = str(sub.keys?.auth, 100);
      if (!endpoint.startsWith("https://") || !p256dh || !auth) throw new Refused("ข้อมูลการสมัครรับแจ้งเตือนไม่ถูกต้อง");
      await saveChannels((c) => {
        const rest = c.push.filter((d) => d.endpoint !== endpoint);
        if (rest.length >= MAX_DEVICES) throw new Refused(`ลงทะเบียนได้สูงสุด ${MAX_DEVICES} เครื่อง — ลบเครื่องที่ไม่ใช้ก่อน`);
        const old = c.push.find((d) => d.endpoint === endpoint);
        return { ...c, push: [...rest, { id: old?.id ?? uid(), endpoint, keys: { p256dh, auth }, label: str(body.label, 60) || "อุปกรณ์", addedAt: old?.addedAt ?? Date.now() }] };
      });
      return {};
    }
    case "push-remove": {
      // By id (another device from the list), else the calling device itself
      const endpoint = str(body.endpoint, 1000);
      await saveChannels((c) => ({ ...c, push: c.push.filter((d) => (body.id ? d.id !== body.id : d.endpoint !== endpoint)) }));
      return {};
    }

    // ─── Telegram ──────────────────────────────────────────
    case "tg-start": {
      const bot = await tgBotName();
      const code = uid();
      await saveChannels((c) => ({ ...c, bot, link: { code, at: Date.now() } }));
      return { url: `https://t.me/${bot}?start=${code}`, code, bot };
    }
    case "tg-check": {
      const ch = await loadChannels();
      if (!ch.link || Date.now() - ch.link.at > LINK_TTL_MS) return { linked: false, expired: true };
      const chat = await tgFindStart(ch.link.code);
      if (!chat) return { linked: false };
      await saveChannels((c) => ({ ...c, link: null, telegram: [...c.telegram.filter((x) => x.id !== chat.id), chat].slice(-MAX_DEVICES) }));
      await tgSend(chat.id, "เชื่อมต่อแจ้งเตือนแล้ว", "แชตนี้จะได้รับข้อความเมื่อกลยุทธ์ที่เฝ้าอยู่เปลี่ยนสถานะ", `${origin}/alerts`).catch(() => undefined);
      return { linked: true };
    }
    case "tg-remove": {
      await saveChannels((c) => ({ ...c, telegram: c.telegram.filter((x) => x.id !== body.id) }));
      return {};
    }

    // ─── Test ──────────────────────────────────────────────
    case "test": {
      const ch = await loadChannels();
      const here = body.deviceOnly ? ch.push.find((d) => d.endpoint === str(body.endpoint, 1000)) : undefined;
      if (body.deviceOnly && !here) throw new Refused("เครื่องนี้ยังไม่ได้เปิดรับแจ้งเตือน");
      const msg = { title: "ทดสอบแจ้งเตือน", body: "ถ้าเห็นข้อความนี้ แปลว่าช่องทางนี้พร้อมรับสัญญาณแล้ว", tag: `test-${Date.now()}`, path: "/alerts" };
      const sent = await deliver(msg, origin, here ? { deviceId: here.id } : undefined);
      await appendLog([{ id: uid(), time: Date.now(), kind: "test", title: msg.title, body: here ? `ส่งเฉพาะ ${here.label}` : "ส่งทุกช่องทาง", sent }]);
      return { sent };
    }
    default:
      throw new Refused("ไม่รู้จักคำสั่งนี้");
  }
}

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
    return NextResponse.json({ ...extra, view: await view(str(body.endpoint, 1000)) });
  } catch (err) {
    if (err instanceof Refused) return NextResponse.json({ error: err.message }, { status: err.status });
    if (!(err instanceof StorageError)) console.error("[alerts]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "ทำรายการไม่สำเร็จ" }, { status: err instanceof StorageError ? 503 : 500 });
  }
}
