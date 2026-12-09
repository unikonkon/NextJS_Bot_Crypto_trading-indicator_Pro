/**
 * Storage of the signal alerts: a few JSON values in Upstash Redis (REST API, no client library).
 * Without Upstash on a developer machine the values go to files in the system temp folder.
 * Server only.
 *
 * Keys are split by who writes them, so the scheduler and the /alerts page never overwrite each other:
 *   watches   the page          state   the scheduler (under the lock)
 *   channels  the page          log     whoever sends a notification
 *   tick      the scheduler
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { alertsEnv, storageKind } from "./env";
import type { AlertLog, AlertWatch, Channels, WatchState } from "./types";
import { MAX_LOG } from "./types";

export const K = {
  watches: "alerts:watches",
  state: "alerts:state",
  channels: "alerts:channels",
  log: "alerts:log",
  tick: "alerts:tick",
  lock: "alerts:lock",
} as const;

export class StorageError extends Error {}

// ─── Upstash REST ────────────────────────────────────────────
async function upstash(commands: (string | number)[][]): Promise<unknown[]> {
  const e = alertsEnv();
  let res: Response;
  try {
    res = await fetch(`${e.upstashUrl}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${e.upstashToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(commands),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    throw new StorageError(`ติดต่อที่เก็บข้อมูล (Upstash) ไม่ได้: ${err instanceof Error ? err.message : String(err)}`);
  }
  const body = (await res.json().catch(() => null)) as { result?: unknown; error?: string }[] | { error?: string } | null;
  if (!res.ok || !Array.isArray(body)) {
    const why = body && !Array.isArray(body) && body.error ? body.error : `HTTP ${res.status}`;
    throw new StorageError(`ที่เก็บข้อมูล (Upstash) ตอบผิดพลาด: ${why}`);
  }
  return body.map((r) => {
    if (r.error) throw new StorageError(`ที่เก็บข้อมูล (Upstash): ${r.error}`);
    return r.result;
  });
}

// ─── Local files (development only) ──────────────────────────
const DIR = path.join(tmpdir(), "indicators-alerts");
const fileOf = (key: string) => path.join(DIR, `${key.replace(/[^a-z0-9]+/gi, "_")}.json`);

async function fileGet(key: string): Promise<string | null> {
  try {
    return await readFile(fileOf(key), "utf8");
  } catch {
    return null;
  }
}

// ─── Key/value ───────────────────────────────────────────────
function need(): "upstash" | "file" {
  const kind = storageKind();
  if (!kind) throw new StorageError("ยังไม่ได้ตั้งที่เก็บข้อมูล (UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN)");
  return kind;
}

function parse(raw: unknown): unknown {
  if (typeof raw !== "string") return raw ?? null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function kvGet(keys: string[]): Promise<unknown[]> {
  if (need() === "upstash") return ((await upstash([["MGET", ...keys]]))[0] as unknown[]).map(parse);
  return Promise.all(keys.map(async (k) => parse(await fileGet(k))));
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  const raw = JSON.stringify(value);
  if (need() === "upstash") {
    await upstash([["SET", key, raw]]);
    return;
  }
  await mkdir(DIR, { recursive: true });
  await writeFile(fileOf(key), raw, "utf8");
}

/** Take the lock for `seconds` (false = someone else holds it) */
export async function kvLock(seconds: number): Promise<boolean> {
  if (need() === "upstash") return (await upstash([["SET", K.lock, String(Date.now()), "NX", "EX", seconds]]))[0] === "OK";
  if (Number(await fileGet(K.lock)) > Date.now()) return false;
  await mkdir(DIR, { recursive: true });
  await writeFile(fileOf(K.lock), String(Date.now() + seconds * 1000), "utf8");
  return true;
}

export async function kvUnlock(): Promise<void> {
  if (need() === "upstash") {
    await upstash([["DEL", K.lock]]);
    return;
  }
  await rm(fileOf(K.lock), { force: true });
}

// ─── Typed values ────────────────────────────────────────────
export const EMPTY_CHANNELS: Channels = { push: [], telegram: [], link: null, bot: null };

export function asWatches(v: unknown): AlertWatch[] {
  return Array.isArray(v) ? (v as AlertWatch[]).filter((w) => w && typeof w.id === "string" && !!w.preset) : [];
}

export function asStates(v: unknown): Record<string, WatchState> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, WatchState>) : {};
}

export function asChannels(v: unknown): Channels {
  const c = (v && typeof v === "object" ? v : {}) as Partial<Channels>;
  return {
    push: Array.isArray(c.push) ? c.push : [],
    telegram: Array.isArray(c.telegram) ? c.telegram : [],
    link: c.link ?? null,
    bot: c.bot ?? null,
  };
}

export function asLog(v: unknown): AlertLog[] {
  return Array.isArray(v) ? (v as AlertLog[]) : [];
}

export async function loadChannels(): Promise<Channels> {
  return asChannels((await kvGet([K.channels]))[0]);
}

/** Newest first, capped */
export async function appendLog(entries: AlertLog[]): Promise<void> {
  if (!entries.length) return;
  const cur = asLog((await kvGet([K.log]))[0]);
  await kvSet(K.log, [...entries.slice().reverse(), ...cur].slice(0, MAX_LOG));
}
