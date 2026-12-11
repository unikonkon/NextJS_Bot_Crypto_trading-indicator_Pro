"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { X } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}

/** From this width up the sheet is a side drawer (Tailwind `sm`) and is not dragged */
const DRAWER_QUERY = "(min-width: 40rem)";
/** A mouse has to travel this far before a press on the grip becomes a drag */
const MOUSE_SLOP = 4;
/** Let go past this much of the sheet's height (or this many px, whichever is less) and it closes */
const CLOSE_RATIO = 0.3;
const CLOSE_PX = 160;
/** …or flick it down faster than this (px per ms) after at least FLICK_MIN px */
const FLICK_SPEED = 0.6;
const FLICK_MIN = 24;
const SETTLE_MS = 200;

/**
 * Drag-down-to-close for the bottom sheet.
 * The grip (handle + title row) always drags; the content drags only while it is scrolled to its top,
 * so a list inside still scrolls normally. Works with a finger anywhere and with a mouse on the grip.
 * Styles are written straight to the elements — a drag must not re-render the sheet's content every frame.
 */
function useDragToClose(active: boolean, panelRef: React.RefObject<HTMLDivElement | null>, backdropRef: React.RefObject<HTMLDivElement | null>, onClose: () => void) {
  const closeRef = React.useRef(onClose);
  React.useEffect(() => { closeRef.current = onClose; });

  React.useEffect(() => {
    const panel = panelRef.current;
    const backdrop = backdropRef.current;
    if (!active || !panel || !backdrop) return;

    let phase: "idle" | "pending" | "drag" | "closing" = "idle";
    let startX = 0, startY = 0, offset = 0;
    let lastY = 0, lastT = 0, speed = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    /** Can a gesture that starts on this element pull the sheet? */
    const canStart = (target: EventTarget | null): "grip" | "body" | null => {
      if (phase !== "idle" || !(target instanceof Element) || window.matchMedia(DRAWER_QUERY).matches) return null;
      if (target.closest("[data-sheet-grip]")) return "grip";
      // Things that use a vertical drag themselves
      if (target.closest("canvas, input[type=range], [data-sheet-no-drag]")) return null;
      // Every scroller between the finger and the sheet must be at its top — otherwise this is a scroll
      for (let el: Element | null = target; el && el !== panel; el = el.parentElement) {
        if (el.scrollTop > 0) return null;
      }
      return "body";
    };

    const press = (x: number, y: number) => {
      phase = "pending";
      startX = x; startY = y; offset = 0;
      lastY = y; lastT = performance.now(); speed = 0;
    };

    const startDrag = (y: number) => {
      phase = "drag";
      startY = y; // no jump: the sheet starts moving from where the finger is now
      for (const el of [panel, backdrop]) { el.style.animation = "none"; el.style.transition = "none"; }
      panel.style.willChange = "transform";
    };

    const drag = (y: number) => {
      const now = performance.now();
      if (now > lastT) speed = 0.7 * ((y - lastY) / (now - lastT)) + 0.3 * speed;
      lastY = y; lastT = now;
      offset = Math.max(0, y - startY);
      panel.style.transform = `translate3d(0, ${offset}px, 0)`;
      backdrop.style.opacity = String(1 - 0.8 * Math.min(1, offset / panel.offsetHeight));
    };

    const release = () => {
      if (phase !== "drag") { phase = "idle"; return; }
      const height = panel.offsetHeight;
      const close = offset > Math.min(CLOSE_PX, height * CLOSE_RATIO) || (speed > FLICK_SPEED && offset > FLICK_MIN);
      panel.style.transition = `transform ${SETTLE_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`;
      backdrop.style.transition = `opacity ${SETTLE_MS}ms linear`;
      panel.style.willChange = "";
      if (close) {
        phase = "closing";
        panel.style.transform = "translate3d(0, 100%, 0)";
        backdrop.style.opacity = "0";
        timer = setTimeout(() => closeRef.current(), SETTLE_MS - 20);
      } else {
        phase = "idle";
        panel.style.transform = "";
        backdrop.style.opacity = "";
      }
    };

    // ── Finger ──
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || !canStart(e.target)) return;
      press(e.touches[0].clientX, e.touches[0].clientY);
    };
    const onTouchMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (phase === "pending") {
        const dx = t.clientX - startX, dy = t.clientY - startY;
        // Up or sideways: scrolling, a slider, a swipe — not ours. Decide on the first move:
        // once the browser has started its own scroll it can no longer be stopped.
        if (dy <= 0 || Math.abs(dx) > dy || !e.cancelable) { phase = "idle"; return; }
        startDrag(t.clientY);
      }
      if (phase !== "drag") return;
      e.preventDefault();
      drag(t.clientY);
    };

    // ── Mouse (a narrow desktop window): the grip only, so text in the content stays selectable ──
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0 || canStart(e.target) !== "grip") return;
      if ((e.target as Element).closest("button, a")) return;
      press(e.clientX, e.clientY);
      panel.setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      if (phase === "pending" && e.clientY - startY > MOUSE_SLOP) startDrag(e.clientY);
      if (phase === "drag") drag(e.clientY);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType === "mouse") release();
    };

    panel.addEventListener("touchstart", onTouchStart, { passive: true });
    panel.addEventListener("touchmove", onTouchMove, { passive: false });
    panel.addEventListener("touchend", release);
    panel.addEventListener("touchcancel", release);
    panel.addEventListener("pointerdown", onPointerDown);
    panel.addEventListener("pointermove", onPointerMove);
    panel.addEventListener("pointerup", onPointerUp);
    panel.addEventListener("pointercancel", onPointerUp);
    return () => {
      clearTimeout(timer);
      panel.removeEventListener("touchstart", onTouchStart);
      panel.removeEventListener("touchmove", onTouchMove);
      panel.removeEventListener("touchend", release);
      panel.removeEventListener("touchcancel", release);
      panel.removeEventListener("pointerdown", onPointerDown);
      panel.removeEventListener("pointermove", onPointerMove);
      panel.removeEventListener("pointerup", onPointerUp);
      panel.removeEventListener("pointercancel", onPointerUp);
    };
  }, [active, panelRef, backdropRef]);
}

/**
 * Bottom sheet on mobile, right-side drawer on ≥ sm screens.
 * Closes on Escape, backdrop click and — as a bottom sheet — by dragging it down; locks page scroll while open.
 */
export function Sheet({ open, onClose, title, description, children, footer, className }: SheetProps) {
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const backdropRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  useDragToClose(mounted && open, panelRef, backdropRef, onClose);

  if (!mounted || !open) return null;

  return createPortal(
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true">
      <div ref={backdropRef} className="absolute inset-0 bg-black/50 animate-in fade-in-0" onClick={onClose} />
      <div
        ref={panelRef}
        className={cn(
          "absolute flex flex-col overflow-hidden bg-background text-foreground ring-1 ring-foreground/10 shadow-xl",
          "inset-x-0 bottom-0 max-h-[88dvh] rounded-t-2xl animate-in slide-in-from-bottom-8",
          "sm:inset-y-0 sm:left-auto sm:right-0 sm:max-h-none sm:w-[440px] sm:rounded-none sm:rounded-l-2xl sm:slide-in-from-bottom-0 sm:slide-in-from-right-8",
          className,
        )}
      >
        {/* Grip: handle + title row. As a bottom sheet, pulling this down closes it (useDragToClose). */}
        <div data-sheet-grip className="shrink-0 border-b max-sm:cursor-grab max-sm:touch-none max-sm:select-none max-sm:active:cursor-grabbing">
          <div aria-hidden className="flex justify-center pb-1 pt-2.5 sm:hidden">
            <span className="h-1.5 w-11 rounded-full bg-muted-foreground/40" />
          </div>
          <div className="flex items-start justify-between gap-3 px-4 pb-3 pt-1 sm:pt-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">{title}</h2>
              {description && <p className="mt-0.5 text-[11px] text-muted-foreground">{description}</p>}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="-mr-1 grid size-10 shrink-0 place-items-center text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="ปิด"
            >
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
        {footer && <div className="border-t px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
