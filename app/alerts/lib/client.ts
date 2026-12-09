/**
 * Browser side of the signal alerts: calls to /api/alerts and the Web Push subscription of this device.
 */
import type { AlertsView, ServerStatus } from "@/lib/alerts/types";

const KEY_STORE = "alerts.key";

/** Password of the alerts API, remembered on this device after the first entry */
export function readKey(): string {
  try {
    return window.localStorage.getItem(KEY_STORE) ?? "";
  } catch {
    return "";
  }
}

export function writeKey(key: string | null) {
  try {
    if (key) window.localStorage.setItem(KEY_STORE, key);
    else window.localStorage.removeItem(KEY_STORE);
  } catch {
    /* storage blocked — the password is asked again next time */
  }
}

export class AlertsError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export async function fetchStatus(): Promise<ServerStatus> {
  const res = await fetch("/api/alerts", { cache: "no-store" });
  if (!res.ok) throw new AlertsError(`อ่านสถานะ server ไม่ได้ (HTTP ${res.status})`, res.status);
  return (await res.json()) as ServerStatus;
}

/** Every action answers with the fresh view of the page */
export async function alertsCall<T = unknown>(key: string, action: string, body: Record<string, unknown> = {}): Promise<T & { view: AlertsView }> {
  const endpoint = (await currentSubscription().catch(() => null))?.endpoint ?? "";
  let res: Response;
  try {
    res = await fetch("/api/alerts", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-alerts-key": key },
      body: JSON.stringify({ ...body, action, endpoint }),
      cache: "no-store",
    });
  } catch {
    throw new AlertsError("ติดต่อ server ไม่ได้ — ตรวจอินเทอร์เน็ตแล้วลองใหม่", 0);
  }
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new AlertsError(json.error || `ทำรายการไม่สำเร็จ (HTTP ${res.status})`, res.status);
  return json as T & { view: AlertsView };
}

// ─── Web Push on this device ─────────────────────────────────
export type PushSupport =
  | "ok"
  /** iPhone / iPad in a browser tab: push exists only in the app opened from the Home Screen icon */
  | "ios-browser"
  | "unsupported";

function isIos(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function isStandalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
}

export function pushSupport(): PushSupport {
  if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) return "ok";
  return isIos() && !isStandalone() ? "ios-browser" : "unsupported";
}

export async function swReady(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  return navigator.serviceWorker.ready;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return reg ? reg.pushManager.getSubscription() : null;
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "=");
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function sameBytes(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.length) return false;
  const x = new Uint8Array(a);
  return x.every((v, i) => v === b[i]);
}

/**
 * Asks for the notification permission and subscribes this device.
 * Must be called straight from a tap — iOS refuses the permission prompt otherwise.
 */
export async function subscribePush(vapidPublicKey: string): Promise<PushSubscription> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error(permission === "denied"
      ? "เครื่องนี้ปิดการแจ้งเตือนของแอปไว้ — เปิดที่ การตั้งค่า > การแจ้งเตือน แล้วลองใหม่"
      : "ยังไม่ได้อนุญาตการแจ้งเตือน");
  }
  const reg = await swReady();
  const key = keyBytes(vapidPublicKey);
  let sub = await reg.pushManager.getSubscription();
  // Subscribed with another server key (the keys were replaced) — start over
  if (sub && !sameBytes(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  return sub ?? reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

export async function unsubscribePush(): Promise<string | null> {
  const sub = await currentSubscription();
  if (!sub) return null;
  await sub.unsubscribe();
  return sub.endpoint;
}

/** "iPhone · แอปบนหน้าจอโฮม", "Mac · Chrome" */
export function deviceLabel(): string {
  const ua = navigator.userAgent;
  const device = /iPhone/.test(ua) ? "iPhone" : isIos() ? "iPad" : /Android/.test(ua) ? "Android" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "อุปกรณ์";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\/|CriOS\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "เบราว์เซอร์";
  return `${device} · ${isStandalone() ? "แอปบนหน้าจอโฮม" : browser}`;
}

/** A notification shown by this device itself (no server) — only once the permission is granted */
export async function showLocalNotification(title: string, body: string, tag?: string): Promise<boolean> {
  if (pushSupport() !== "ok" || Notification.permission !== "granted") return false;
  try {
    const reg = await swReady();
    await reg.showNotification(title, { body, tag, icon: "/icon-192.png", badge: "/icon-192.png", data: { url: window.location.href } });
    return true;
  } catch {
    return false;
  }
}
