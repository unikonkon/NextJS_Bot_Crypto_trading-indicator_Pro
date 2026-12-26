import { cn } from "@/lib/utils";
import type { TradeSpan } from "@/lib/engine/types";
import type { KlineData } from "@/lib/types/kline";
import { shortPct } from "./try-parts";

const W = 150;
const H = 56;
/** Candles drawn at most: a long trade is drawn with several bars per candle */
const MAX_CANDLES = 34;

/** Index of the last bar opened at or before `time` */
function barAt(klines: KlineData[], time: number): number {
  let lo = 0, hi = klines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (klines[mid].openTime <= time) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** One real trade on its candles, marked like on the price chart: band, triangle at the entry, dot at the exit */
export function TradePicture({ klines, trade, label }: { klines: KlineData[]; trade: TradeSpan | null; label: string }) {
  if (!trade || !klines.length) {
    return <span className="block min-w-0 rounded-lg bg-muted/40 px-2 py-1.5 text-[11px] leading-tight text-muted-foreground">{label}<span className="grid h-14 place-items-center">ไม่มี</span></span>;
  }
  const i0 = barAt(klines, trade.entryTime), i1 = barAt(klines, trade.exitTime);
  const pad = Math.max(4, Math.round((i1 - i0) * 0.25));
  const from = Math.max(0, i0 - pad), to = Math.min(klines.length - 1, i1 + pad);
  const per = Math.max(1, Math.ceil((to - from + 1) / MAX_CANDLES));
  const candles: { o: number; h: number; l: number; c: number }[] = [];
  for (let i = from; i <= to; i += per) {
    const part = klines.slice(i, Math.min(to + 1, i + per));
    candles.push({ o: +part[0].open, c: +part[part.length - 1].close, h: Math.max(...part.map((k) => +k.high)), l: Math.min(...part.map((k) => +k.low)) });
  }
  const max = Math.max(trade.entryPrice, trade.exitPrice, ...candles.map((k) => k.h));
  const min = Math.min(trade.entryPrice, trade.exitPrice, ...candles.map((k) => k.l));
  const step = W / candles.length;
  const y = (v: number) => 5 + ((max - v) / (max - min || 1)) * (H - 10);
  const x = (i: number) => (Math.floor((i - from) / per) + 0.5) * step;
  const won = trade.pnlPct > 0;
  const long = trade.side === "long";
  const [ex, ey, qx, qy] = [x(i0), y(trade.entryPrice), x(i1), y(trade.exitPrice)];
  const tip = long ? -4 : 4;
  return (
    <span className="block min-w-0 rounded-lg bg-muted/40 px-2 py-1.5">
      <span className="flex justify-between gap-1 text-[11px] leading-tight text-muted-foreground">{label}<b className={cn("tabular-nums", won ? "text-up" : "text-down")}>{shortPct(trade.pnlPct)}</b></span>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-1 block h-14 w-full" role="img" aria-label={`${label} ${shortPct(trade.pnlPct)}`}>
        <rect x={ex} width={Math.max(1, qx - ex)} y="0" height={H} className={won ? "fill-up" : "fill-down"} opacity="0.1" />
        {candles.map((k, i) => {
          const cx = (i + 0.5) * step;
          const up = k.c >= k.o;
          return (
            <g key={i} className={up ? "fill-up stroke-up" : "fill-down stroke-down"} opacity={0.55}>
              <line x1={cx} x2={cx} y1={y(k.h)} y2={y(k.l)} strokeWidth="0.8" />
              <rect x={cx - step * 0.32} width={step * 0.64} y={y(Math.max(k.o, k.c))} height={Math.max(0.8, Math.abs(y(k.o) - y(k.c)))} stroke="none" />
            </g>
          );
        })}
        <path d={`M${ex - 4} ${ey - tip}L${ex} ${ey + tip}L${ex + 4} ${ey - tip}Z`} className={cn("stroke-card [paint-order:stroke]", long ? "fill-primary" : "fill-warn")} strokeWidth="1.5" />
        <circle cx={qx} cy={qy} r="3.4" className={cn("stroke-card [paint-order:stroke]", won ? "fill-up" : "fill-down")} strokeWidth="1.5" />
      </svg>
    </span>
  );
}
