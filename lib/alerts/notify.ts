/** Sends one notification to every registered channel (Web Push devices + Telegram chats). Server only. */
import webpush from "web-push";
import { alertsEnv } from "./env";
import type { AlertMessage } from "./message";
import { K, kvSet, loadChannels } from "./store";
import { TelegramError, tgSend } from "./telegram";
import type { Channels, Delivery, PushDevice } from "./types";

/**
 * Declarative Web Push payload (iOS 18.4+ shows it by itself); the service worker (public/sw.js) reads the
 * same JSON on browsers that hand the message to it.
 */
function pushPayload(msg: AlertMessage, origin: string): string {
  return JSON.stringify({
    web_push: 8030,
    notification: { title: msg.title, body: msg.body, navigate: `${origin}${msg.path}`, tag: msg.tag, silent: false },
  });
}

function vapid(origin: string) {
  const e = alertsEnv();
  const subject = e.vapidSubject || (origin.startsWith("https://") ? origin : "mailto:alerts@localhost");
  return { subject, publicKey: e.vapidPublic, privateKey: e.vapidPrivate };
}

async function pushOne(d: PushDevice, payload: string, origin: string): Promise<"ok" | "gone" | "failed"> {
  try {
    await webpush.sendNotification({ endpoint: d.endpoint, keys: d.keys }, payload, { vapidDetails: vapid(origin), TTL: 6 * 3600, urgency: "high" });
    return "ok";
  } catch (err) {
    const code = (err as { statusCode?: number }).statusCode;
    // The subscription was removed on the device (notifications turned off / app deleted)
    if (code === 404 || code === 410) return "gone";
    console.error("[alerts] push failed", code ?? "", err instanceof Error ? err.message : err);
    return "failed";
  }
}

/**
 * `origin`: address of this site ("https://…"), for the page a tap opens.
 * `only`: send to this push device only (the "test this device" button).
 */
export async function deliver(msg: AlertMessage, origin: string, only?: { deviceId: string }): Promise<Delivery> {
  const e = alertsEnv();
  const ch = await loadChannels();
  const sent: Delivery = { push: 0, telegram: 0, failed: 0 };
  const gonePush = new Set<string>();
  const goneChats = new Set<number>();

  const devices = e.vapidPublic && e.vapidPrivate ? ch.push.filter((d) => !only || d.id === only.deviceId) : [];
  const payload = pushPayload(msg, origin);
  const chats = e.telegramToken && !only ? ch.telegram : [];

  await Promise.all([
    ...devices.map(async (d) => {
      const r = await pushOne(d, payload, origin);
      if (r === "ok") sent.push++;
      else {
        sent.failed++;
        if (r === "gone") gonePush.add(d.id);
      }
    }),
    ...chats.map(async (c) => {
      try {
        await tgSend(c.id, msg.title, msg.body, `${origin}${msg.path}`);
        sent.telegram++;
      } catch (err) {
        sent.failed++;
        if (err instanceof TelegramError && err.gone) goneChats.add(c.id);
        console.error("[alerts] telegram failed", err instanceof Error ? err.message : err);
      }
    }),
  ]);

  if (gonePush.size || goneChats.size) {
    // Read again: the page may have changed the channels while we were sending
    const cur = await loadChannels();
    const next: Channels = { ...cur, push: cur.push.filter((d) => !gonePush.has(d.id)), telegram: cur.telegram.filter((c) => !goneChats.has(c.id)) };
    await kvSet(K.channels, next);
  }
  return sent;
}
