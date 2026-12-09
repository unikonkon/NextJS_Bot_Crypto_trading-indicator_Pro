"use client";

/**
 * What the bot page does to get the user's attention while the app is open:
 * a sound, a system notification and a short banner when the bot opens / closes a position or fails,
 * and a screen wake lock so a phone does not lock (a locked phone freezes the page and the bot with it).
 *
 * Alerts while the app is closed come from the server instead — see /alerts.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { showLocalNotification } from "@/app/alerts/lib/client";
import type { Bot, BotLog } from "./use-bot";

type Tone = "open" | "close" | "error";

/** Banner stays this long */
const TOAST_MS = 9_000;

// ─── Sound (Web Audio — no audio file) ───────────────────────
let audioCtx: AudioContext | null = null;

function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  audioCtx ??= new Ctor();
  return audioCtx;
}

/** Browsers start audio only from a tap — call this inside one (also after the app returns to the screen) */
export function unlockAudio() {
  const c = audio();
  if (c && c.state !== "running") void c.resume().catch(() => undefined);
}

const NOTES: Record<Tone, number[]> = { open: [660, 880], close: [880, 660], error: [220, 220, 220] };

export function playTone(tone: Tone) {
  const c = audio();
  if (!c || c.state !== "running") return;
  NOTES[tone].forEach((freq, i) => {
    const at = c.currentTime + i * 0.2;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = tone === "error" ? "square" : "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.25, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.18);
    osc.connect(gain).connect(c.destination);
    osc.start(at);
    osc.stop(at + 0.2);
  });
}

const subscribeNever = () => () => undefined;
const isLoud = (l: BotLog) => l.kind === "open" || l.kind === "close" || l.kind === "error";

export function useBotAlerts(bot: Bot) {
  const { logs, loaded, running } = bot;
  const { sound, notify, keepAwake } = bot.settings;
  const wakeSupported = useSyncExternalStore(subscribeNever, () => "wakeLock" in navigator, () => false);
  const [awake, setAwake] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  /** Only events from this visit are announced — not the history restored from the last one */
  const [since] = useState(() => Date.now());

  // Audio can start only after a tap
  useEffect(() => {
    if (!sound) return;
    window.addEventListener("pointerdown", unlockAudio);
    return () => window.removeEventListener("pointerdown", unlockAudio);
  }, [sound]);

  // Sound + system notification for each new event
  const seen = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!loaded) return;
    const newest = logs[0]?.id ?? null;
    if (seen.current === undefined) {
      seen.current = newest;
      return;
    }
    const upTo = seen.current === null ? -1 : logs.findIndex((l) => l.id === seen.current);
    seen.current = newest;
    const fresh = (upTo === -1 ? logs : logs.slice(0, upTo)).filter((l) => isLoud(l) && l.time >= since);
    if (!fresh.length) return;
    const top = fresh[0];
    if (sound) playTone(top.kind as Tone);
    if (notify) for (const l of fresh.slice(0, 3).reverse()) void showLocalNotification(l.text, l.detail ?? "", `bot-${l.id}`);
  }, [logs, loaded, since, sound, notify]);

  // Screen wake lock while the bot runs (the system drops it whenever the page is hidden — take it again on return)
  useEffect(() => {
    if (!running || !keepAwake || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let ended = false;
    const take = async () => {
      if (ended || lock || document.visibilityState !== "visible") return;
      try {
        const l = await navigator.wakeLock.request("screen");
        if (ended) {
          void l.release().catch(() => undefined);
          return;
        }
        lock = l;
        setAwake(true);
        l.addEventListener("release", () => {
          if (lock === l) lock = null;
          setAwake(false);
        });
      } catch {
        setAwake(false); // refused (low battery mode, …)
      }
    };
    const onVisibility = () => void take();
    void take();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      ended = true;
      document.removeEventListener("visibilitychange", onVisibility);
      void lock?.release().catch(() => undefined);
    };
  }, [running, keepAwake]);

  // Banner: the newest event of this visit, until dismissed or TOAST_MS have passed
  const candidate = logs.find((l) => isLoud(l) && l.time >= since) ?? null;
  const toast = candidate && candidate.id !== dismissed ? candidate : null;
  const toastId = toast?.id ?? null;
  useEffect(() => {
    if (!toastId) return;
    const t = setTimeout(() => setDismissed(toastId), TOAST_MS);
    return () => clearTimeout(t);
  }, [toastId]);

  return {
    wakeSupported,
    /** The screen is being kept on right now */
    awake: awake && running && keepAwake,
    toast,
    dismissToast: () => setDismissed(toastId),
  };
}

export type BotAlerts = ReturnType<typeof useBotAlerts>;
