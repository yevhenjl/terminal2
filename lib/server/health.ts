import { DEFAULTS } from "@/config/defaults";
import type { ClockState } from "@/lib/clock/clock-sync";
import type { RestState } from "@/lib/exchange/binance/rate-limiter";
import type { WsRouteHealth } from "@/lib/ws/ws-manager";
import type { LongShortState } from "./long-short";
import type { OiFallbackState } from "./oi-fallback";

export interface ScreenerStats {
  started: boolean;
  /** Symbols in the asset list / screener. */
  symbols: number;
  /** The times without prices since the start of the server, oldest first: it slept, or the stream was down. */
  gaps: { from: number; to: number }[];
  /** Focus: the listed symbols on the trader's charts, as last reported within `focus.ttlSec` (PRD §3). */
  focus: string[];
  /** Candidates: Universe symbols with an active Signal (PRD §10.1). */
  candidates: string[];
  /** The OI fallback queue (PRD §10.3): symbols it follows, its `/futures/data` requests in 5 min and its cap. */
  oiFallback: OiFallbackState;
  /** The long/short ratio queue (PRD §2, hint H14): symbols answered, its `/futures/data` requests in 5 min and its cap. */
  longShort: LongShortState;
}

export type WsHealth = WsRouteHealth<string> & { name: string };

export interface HealthInput {
  now: number;
  ws: WsHealth[];
  rest: RestState;
  clock: ClockState;
  screener: ScreenerStats;
  /** Bytes. `heapTotal` is what V8 holds for the heap, `newSpace` its part for new objects, `external` buffers outside it. */
  memory: { rss: number; heapUsed: number; heapTotal: number; newSpace: number; external: number };
}

export interface Health {
  status: "ok" | "degraded";
  time: number;
  ws: WsHealth[];
  rest: RestState;
  clock: ClockState;
  screener: ScreenerStats;
  memory: { rssMb: number; heapUsedMb: number; heapTotalMb: number; newSpaceMb: number; externalMb: number };
  warnings: string[];
}

const toMb = (bytes: number) => Math.round(bytes / (1024 * 1024));

/** Payload of `GET /api/health` (PRD §15 «Наблюдаемость»), assembled from plain state snapshots. */
export function buildHealth({ now, ws, rest, clock, screener, memory }: HealthInput): Health {
  const warnings: string[] = [];
  if (clock.warning) warnings.push(`clock offset against the exchange is ${Math.round(clock.offsetMs ?? 0)} ms (> 1 s)`);
  if (rest.status === "banned") warnings.push(`Binance REST is stopped by an IP ban for ${rest.retryAfterSec} s`);
  if (rest.status === "paused") warnings.push(`Binance REST is paused by a 429 for ${rest.retryAfterSec} s`);
  for (const w of ws) if (w.status === "down") warnings.push(`WebSocket ${w.name}/${w.route} is down`);
  for (const w of ws) {
    if (w.lagMs !== null && w.lagMs > DEFAULTS.ws.lag.maxSec * 1000) warnings.push(`WebSocket ${w.name}/${w.route} is ${Math.round(w.lagMs / 1000)} s behind the exchange`);
  }
  if (!screener.started) warnings.push("the screener engine is not running");
  return {
    status: warnings.length === 0 ? "ok" : "degraded",
    time: now,
    ws,
    rest,
    clock,
    screener,
    memory: {
      rssMb: toMb(memory.rss),
      heapUsedMb: toMb(memory.heapUsed),
      heapTotalMb: toMb(memory.heapTotal),
      newSpaceMb: toMb(memory.newSpace),
      externalMb: toMb(memory.external),
    },
    warnings,
  };
}
