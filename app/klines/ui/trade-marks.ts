import type { IChartApiBase, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time, UTCTimestamp } from "lightweight-charts";
import type { Trade } from "@/lib/engine/types";

/** The theme's --up / --down / --primary / --warn (globals.css): a canvas is safest with plain hex */
const COLORS = {
  dark: { up: "#4fcb9c", down: "#f17070", long: "#7ba9d8", short: "#e8b45e", text: "#f2f2f2", halo: "#1f1f1f", band: 0.07 },
  light: { up: "#006d47", down: "#b32228", long: "#28568e", short: "#915200", text: "#2a2622", halo: "#ffffff", band: 0.06 },
};
export const tradeColors = (dark: boolean) => (dark ? COLORS.dark : COLORS.light);

export const ENTRY_WORD: Record<Trade["side"], string> = { long: "Long", short: "Short" };

export interface TradeMarksState {
  trades: Trade[];
  /** The trade picked in the history: stronger, and its words are never left out */
  picked: Trade | null;
  /** The last trade is still open live: its band runs on, without an exit */
  hideEndExit: boolean;
  /** Colour the background from entry to exit */
  bands: boolean;
  dark: boolean;
}

const FONT = "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif";
const utc = (ms: number) => Math.floor(ms / 1000) as UTCTimestamp;
const signed = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(1)}%`;

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];
type Ctx = CanvasRenderingContext2D;
interface Rect { l: number; r: number; t: number; b: number }
interface Spot {
  trade: Trade;
  /** The next trade the other way starts where this one ends: its triangle and word take the usual side of the % */
  flips: boolean;
  /** Still open: no exit is drawn */
  open: boolean;
  x1: number;
  x2: number;
}

/**
 * Trades on the price chart: a band from entry to exit in the colour of the result, a triangle at the entry price
 * and a dot at the exit price with the net %. Words that would land on each other are left out (newest kept).
 */
export class TradeMarks implements ISeriesPrimitive<Time> {
  private at: SeriesAttachedParameter<Time> | null = null;
  private state: TradeMarksState | null = null;
  private readonly views: IPrimitivePaneView[] = [
    { zOrder: () => "bottom", renderer: () => ({ draw: (t) => this.bands(t) }) },
    { zOrder: () => "top", renderer: () => ({ draw: (t) => this.marks(t) }) },
  ];

  attached(p: SeriesAttachedParameter<Time>) {
    this.at = p;
  }

  detached() {
    this.at = null;
  }

  paneViews() {
    return this.views;
  }

  /** null: draw nothing */
  set(state: TradeMarksState | null) {
    this.state = state;
    this.at?.requestUpdate();
  }

  /** The trades in view, with where they start and end */
  private spots(width: number): Spot[] {
    if (!this.at || !this.state) return [];
    const scale = (this.at.chart as IChartApiBase<Time>).timeScale();
    const { trades, hideEndExit } = this.state;
    const out: Spot[] = [];
    for (let i = 0; i < trades.length; i++) {
      const trade = trades[i], next = trades[i + 1];
      const x1 = scale.timeToCoordinate(utc(trade.entryTime)), x2 = scale.timeToCoordinate(utc(trade.exitTime));
      if (x1 === null || x2 === null || x2 < -40 || x1 > width + 40) continue;
      out.push({ trade, x1, x2, open: hideEndExit && trade.exitReason === "end", flips: !!next && next.side !== trade.side && next.entryTime === trade.exitTime });
    }
    return out;
  }

  private bands(target: Target) {
    const s = this.state;
    if (!s?.bands) return;
    const c = tradeColors(s.dark);
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();
      for (const { trade, x1, x2 } of this.spots(mediaSize.width)) {
        ctx.globalAlpha = trade === s.picked ? c.band * 1.9 : c.band;
        ctx.fillStyle = trade.pnlPct >= 0 ? c.up : c.down;
        ctx.fillRect(x1, 0, Math.max(1, x2 - x1), mediaSize.height);
      }
      ctx.restore();
    });
  }

  private marks(target: Target) {
    const s = this.state, series = this.at?.series;
    if (!s || !series) return;
    const c = tradeColors(s.dark);
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const spots = this.spots(mediaSize.width);
      if (!spots.length) return;
      // Smaller when many trades share the width
      const room = mediaSize.width / spots.length;
      const base = room > 40 ? 1 : room > 14 ? 0.8 : 0.6;
      ctx.save();
      ctx.lineJoin = "round";
      const words: { text: string; x: number; y: number; up: boolean; other?: number; color: string; size: number; must: boolean; rank: number }[] = [];
      spots.forEach(({ trade, x1, x2, open, flips }, i) => {
        const long = trade.side === "long", on = trade === s.picked;
        const k = on ? 1.3 : base;
        const y1 = series.priceToCoordinate(trade.entryPrice), y2 = series.priceToCoordinate(trade.exitPrice);
        if (y1 !== null) {
          triangle(ctx, x1, y1, long, 7 * k, long ? c.long : c.short, c.halo);
          words.push({ text: ENTRY_WORD[trade.side], x: x1, y: y1 + (long ? 1 : -1) * (13 * k + 3), up: !long, other: y1 + (long ? -4 : 4), color: c.text, size: on ? 14 : 12, must: on, rank: i });
        }
        if (y2 !== null && !open) {
          const color = trade.pnlPct >= 0 ? c.up : c.down;
          ctx.beginPath();
          ctx.arc(x2, y2, 4.5 * k, 0, Math.PI * 2);
          ctx.lineWidth = 2;
          ctx.strokeStyle = c.halo;
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.fill();
          const up = long !== flips;
          // The % comes before every entry word
          words.push({ text: `${on && trade.exitReason === "end" ? "ถืออยู่ " : ""}${signed(trade.pnlPct)}`, x: x2, y: y2 + (up ? -1 : 1) * (4.5 * k + 5), up, color, size: on ? 16 : 14, must: on, rank: i + spots.length });
        }
      });

      words.sort((a, b) => Number(b.must) - Number(a.must) || b.rank - a.rank);
      const taken: Rect[] = [];
      for (const w of words) {
        ctx.font = `700 ${w.size}px ${FONT}`;
        const m = ctx.measureText(w.text);
        const h = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent, half = m.width / 2;
        // Never cut off by the edge of the pane; a mark outside it takes its word along
        if (w.x < 0 || w.x > mediaSize.width) continue;
        const x = Math.min(Math.max(w.x, half + 3), mediaSize.width - half - 3);
        const place = (y: number, up: boolean): Rect => {
          const t = Math.min(Math.max(up ? y - h : y, 3), mediaSize.height - h - 3);
          return { l: x - half - 2, r: x + half + 2, t: t - 1, b: t + h + 1 };
        };
        const hits = (r: Rect) => taken.some((o) => r.l < o.r && r.r > o.l && r.t < o.b && r.b > o.t);
        let r = place(w.y, w.up);
        if (hits(r)) {
          if (!w.must) continue;
          // The picked trade's word always shows: on the other side of its triangle when that side is free
          const flipped = w.other === undefined ? r : place(w.other, !w.up);
          if (!hits(flipped)) r = flipped;
        }
        taken.push(r);
        const t = r.t + 1;
        ctx.textAlign = "center";
        ctx.textBaseline = "alphabetic";
        ctx.lineWidth = 4;
        ctx.strokeStyle = c.halo;
        ctx.strokeText(w.text, x, t + m.actualBoundingBoxAscent);
        ctx.fillStyle = w.color;
        ctx.fillText(w.text, x, t + m.actualBoundingBoxAscent);
      }
      ctx.restore();
    });
  }
}

/** Its tip on the price: pointing up from below for a Long, down from above for a Short */
function triangle(ctx: Ctx, x: number, y: number, long: boolean, half: number, color: string, halo: string) {
  const base = y + (long ? 1 : -1) * half * 1.7;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + half, base);
  ctx.lineTo(x - half, base);
  ctx.closePath();
  ctx.lineWidth = 2;
  ctx.strokeStyle = halo;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
}
