/** Telegram Bot API calls used by the signal alerts. Server only. */
import { alertsEnv } from "./env";
import type { TelegramChat } from "./types";

interface TgChat {
  id: number;
  title?: string;
  first_name?: string;
  last_name?: string;
  username?: string;
}

interface TgUpdate {
  update_id: number;
  message?: { text?: string; chat: TgChat };
}

/** `gone`: the chat can no longer be written to (bot blocked / removed) */
export class TelegramError extends Error {
  constructor(message: string, public gone = false) {
    super(message);
  }
}

async function tg<T>(method: string, body: Record<string, unknown> = {}): Promise<T> {
  const e = alertsEnv();
  if (!e.telegramToken) throw new TelegramError("ยังไม่ได้ตั้ง TELEGRAM_BOT_TOKEN");
  let res: Response;
  try {
    res = await fetch(`${e.telegramApi}/bot${e.telegramToken}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new TelegramError(`ติดต่อ Telegram ไม่ได้: ${err instanceof Error ? err.message : String(err)}`);
  }
  const json = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string; error_code?: number } | null;
  if (!json?.ok) {
    const code = json?.error_code ?? res.status;
    const why = code === 401 ? "TELEGRAM_BOT_TOKEN ไม่ถูกต้อง"
      : code === 409 ? "บอทนี้ตั้ง webhook ไว้ที่อื่น — ใช้บอทที่สร้างใหม่สำหรับแอปนี้"
      : json?.description ?? `HTTP ${res.status}`;
    throw new TelegramError(`Telegram: ${why}`, code === 403 || (code === 400 && /chat not found/i.test(json?.description ?? "")));
  }
  return json.result as T;
}

export async function tgBotName(): Promise<string> {
  return (await tg<{ username: string }>("getMe")).username;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** `url`: adds an "open the app" button (Telegram accepts https links only) */
export async function tgSend(chatId: number, title: string, body: string, url?: string): Promise<void> {
  await tg("sendMessage", {
    chat_id: chatId,
    text: `<b>${esc(title)}</b>\n${esc(body)}`,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...(url?.startsWith("https://") ? { reply_markup: { inline_keyboard: [[{ text: "เปิดแอป", url }]] } } : {}),
  });
}

/** Looks for "/start <code>" among the messages the bot has received (null = not sent yet) */
export async function tgFindStart(code: string): Promise<TelegramChat | null> {
  const updates = await tg<TgUpdate[]>("getUpdates", { timeout: 0, limit: 100, allowed_updates: ["message"] });
  const hit = updates.find((u) => {
    const m = /^\/start(?:@\w+)?\s+(\S+)/.exec(u.message?.text?.trim() ?? "");
    return m?.[1] === code;
  });
  if (!hit?.message) return null;
  // Mark everything up to here as read, so an old "/start" is never matched again
  await tg("getUpdates", { offset: updates[updates.length - 1].update_id + 1, timeout: 0, limit: 1 }).catch(() => undefined);
  const c = hit.message.chat;
  const name = c.title ?? ([c.first_name, c.last_name].filter(Boolean).join(" ") || c.username || String(c.id));
  return { id: c.id, name, addedAt: Date.now() };
}
