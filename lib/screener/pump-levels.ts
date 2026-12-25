// «Памп дошёл до 4ч уровня» (PRD §10.9, H28): the 4h levels of every coin that rises 5% in 5 minutes, and the moment its price comes
// up to one. The candles are asked for only when a pump begins, so the rest of the market costs nothing.

import { DEFAULTS } from "@/config/defaults";
import { tfMs } from "@/lib/chart/countdown";
import { roundToTick } from "@/lib/fib/levels";
import { makeHint } from "@/lib/hints/rules";
import { periodStart } from "@/lib/levels/period";
import { htfLevels, type HtfLevels } from "@/lib/levels/zones";
import { consoleLogger, type Logger } from "@/lib/log";
import type { Candle, Hint, HtfTF } from "@/lib/types";
import type { ImpulseRow } from "./events";

const CFG = DEFAULTS.screener.pumpLevels;
const HTF: HtfTF = CFG.htf;

/** A level a pump comes to from below: the High of the previous 4h candle, or a strong 4h zone. */
interface PumpLevel {
  kind: "PH" | "zone";
  from: number;
  to: number;
  strength?: number;
}

interface Pump {
  /** The price at the last look at the levels; before the first one, the low the pump began from. */
  price: number;
  levels: { periodT: number; list: readonly PumpLevel[] } | null;
  loading: boolean;
  retryAt: number;
  /** Since when the coin is no pump any more; null while it is one. */
  goneAt: number | null;
}

/** What the watch reads of a pump: the coin's row in the «Импульс» table, or its rise where the row is of a fall (`PumpRise`). */
export type PumpRow = Pick<ImpulseRow, "symbol" | "side" | "state" | "m5Pct" | "since">;

/**
 * The rise of 5% and more of one coin. The table keeps one row a coin, that of the larger move: a coin that fell 7% and rose 6%
 * within the same 5 minutes is a fall there, and the levels its rise reached would be lost.
 */
export class PumpRise {
  private m5Pct = 0;
  private since = -Infinity;
  private at = -Infinity;

  /** One second: M↑₅ of the coin in percent, null while it is not scanned. */
  step(upPct: number | null, ts: number): void {
    if (upPct === null || upPct < DEFAULTS.screener.impulse.pct5m) return;
    if (!this.holds(ts)) this.since = ts;
    this.m5Pct = Math.round(upPct * 100) / 100;
    this.at = ts;
  }

  /** The rise as a row, for `pumpLevels.riseKeepSec` after it was last one; null without it. */
  row(symbol: string, ts: number): PumpRow | null {
    return this.holds(ts) ? { symbol, side: "long", state: this.at === ts ? "active" : "tail", m5Pct: this.m5Pct, since: this.since } : null;
  }

  private holds(ts: number): boolean {
    return ts - this.at <= CFG.riseKeepSec * 1000;
  }
}

export interface PumpLevelWatchOptions {
  loadKlines: (symbol: string, tf: HtfTF, limit: number) => Promise<Candle[]>;
  /** Exchange time, ms. */
  now: () => number;
  log?: Logger;
}

/** What the watch reads of a symbol now: the last price and the lowest one of the Impulse's window. */
export interface PumpMarket {
  price: number;
  low: number;
  tickSize: string;
}

/** The levels that are worth a Hint; the edges of a zone are rounded to the tick, as on the chart. */
function levelsOf({ ph, zones }: HtfLevels, tickSize: string): PumpLevel[] {
  return [
    ...zones.filter((z) => z.strength >= CFG.minZoneStrength).map((z) => ({ kind: "zone" as const, from: roundToTick(z.lo, tickSize), to: roundToTick(z.hi, tickSize), strength: z.strength })),
    ...(ph === null ? [] : [{ kind: "PH" as const, from: ph, to: ph }]),
  ];
}

const overlaps = (a: Pick<PumpLevel, "from" | "to">, b: Pick<PumpLevel, "from" | "to">) => a.from <= b.to && b.from <= a.to;

/**
 * Watches the coins whose Impulse up is in the table, its grey tail included, and those that rise as much under the row of a fall. A level is reached when the price comes to its
 * near edge from below. The first 5% of a pump are over before it is one, and its levels take a moment to load: a level passed
 * by then is told at the first look, with how far beyond it the price is.
 */
export class PumpLevelWatch {
  private readonly pumps = new Map<string, Pump>();
  /** Levels already told of, by symbol; quiet for `repeatMin`. */
  private readonly told = new Map<string, { from: number; to: number; at: number }[]>();
  private readonly log: Logger;

  constructor(private readonly opts: PumpLevelWatchOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  /** How far back `restore` needs the Hints. */
  static readonly memoryMs = CFG.repeatMin * 60_000;

  /** Takes back what was told before a restart. */
  restore(hints: readonly Pick<Hint, "symbol" | "ts" | "payload">[]): void {
    for (const { symbol, ts, payload } of hints) {
      const [from, to] = [Number(payload.from), Number(payload.to)];
      if (Number.isFinite(from) && Number.isFinite(to)) this.remember(symbol, { from, to }, ts);
    }
  }

  /** One second: `rows` are the Impulses in the table and the rises without a row of their own. At most one Hint a symbol. */
  step(ts: number, rows: readonly PumpRow[], market: (symbol: string) => PumpMarket | null): Hint[] {
    this.forget(ts);
    const up = new Map(rows.filter((r) => r.side === "long" && r.state !== "expired").map((r) => [r.symbol, r]));
    for (const [symbol, pump] of this.pumps) if (!up.has(symbol)) this.pause(symbol, pump, ts, market(symbol)?.price ?? null);
    const hints: Hint[] = [];
    for (const [symbol, row] of up) {
      const now = market(symbol);
      if (!now) continue;
      let pump = this.pumps.get(symbol);
      if (!pump) this.pumps.set(symbol, (pump = { price: startOf(row, now, ts), levels: null, loading: false, retryAt: 0, goneAt: null }));
      pump.goneAt = null;
      // the closing kline of the last period is final a little after the new one opens; until then no level is certain
      const periodT = periodStart(HTF, ts);
      if (pump.levels?.periodT !== periodT) {
        if (ts - periodT >= CFG.reloadDelaySec * 1000) this.load(symbol, pump, periodT, ts, now.tickSize);
        continue;
      }
      const level = reached(pump, now.price);
      pump.price = now.price;
      // counted from the Hint, not from a silent touch: a level the price keeps coming back to is told once an hour
      if (!level || this.isQuiet(symbol, level)) continue;
      hints.push(hintOf(symbol, level, now.price, row.m5Pct, ts));
      this.remember(symbol, level, ts);
    }
    return hints;
  }

  /**
   * A pump that is over is remembered for the length of its window: a rise that comes back around 5% is the same one, and the
   * levels it is already above are no news. Only the way down is followed, so a level reached anew from below still is.
   */
  private pause(symbol: string, pump: Pump, ts: number, price: number | null): void {
    pump.goneAt ??= ts;
    if (ts - pump.goneAt > DEFAULTS.screener.impulse.windowSec * 1000) this.pumps.delete(symbol);
    else if (price !== null) pump.price = Math.min(pump.price, price);
  }

  private load(symbol: string, pump: Pump, periodT: number, ts: number, tickSize: string): void {
    if (pump.loading || ts < pump.retryAt) return;
    pump.loading = true;
    void this.opts.loadKlines(symbol, HTF, CFG.historyBars)
      .then((candles) => { pump.levels = { periodT, list: levelsOf(htfLevels(candles, HTF, periodT), tickSize) }; })
      .catch((error: unknown) => {
        const again = pump.retryAt > 0;
        pump.retryAt = this.opts.now() + CFG.retrySec * 1000;
        this.log[again ? "info" : "warn"]("pump levels: 4h candles not loaded, trying again", { symbol, error: String(error) });
      })
      .finally(() => { pump.loading = false; });
  }

  private isQuiet(symbol: string, level: PumpLevel): boolean {
    return (this.told.get(symbol) ?? []).some((t) => overlaps(t, level));
  }

  private remember(symbol: string, { from, to }: Pick<PumpLevel, "from" | "to">, at: number): void {
    const others = (this.told.get(symbol) ?? []).filter((t) => t.from !== from || t.to !== to);
    this.told.set(symbol, [...others, { from, to, at }]);
  }

  private forget(ts: number): void {
    for (const [symbol, list] of this.told) {
      const kept = list.filter((t) => ts - t.at < PumpLevelWatch.memoryMs);
      if (kept.length === 0) this.told.delete(symbol);
      else if (kept.length < list.length) this.told.set(symbol, kept);
    }
  }
}

/**
 * Where the pump began: the low of its window. A row taken back from the journal after a restart meets a window that begins with
 * the restart, so its own move says how far below the price that was.
 */
function startOf({ state, since, m5Pct }: PumpRow, { price, low }: PumpMarket, ts: number): number {
  const restored = state === "active" && ts - since > CFG.restoredSec * 1000;
  return restored ? Math.min(low, price / (1 + m5Pct / 100)) : low;
}

const beyond = ({ to }: PumpLevel, price: number) => Math.max(0, price - to);

/**
 * The level the price has come to since the last look; of several, the one nearest to the price, a zone before a line in it. If that
 * one is quiet, the farther ones are not told in its place: they are older news than what was already said.
 */
function reached({ price: before, levels }: Pump, price: number): PumpLevel | null {
  const passed = levels!.list.filter((l) => before < l.from && price >= l.from);
  return passed.sort((a, b) => beyond(a, price) - beyond(b, price) || (b.strength ?? 0) - (a.strength ?? 0))[0] ?? null;
}

function hintOf(symbol: string, { kind, from, to, strength }: PumpLevel, price: number, m5Pct: number, ts: number): Hint {
  const beyondPct = Math.round((beyond({ kind, from, to }, price) / to) * 1000) / 10;
  const candleTime = Math.floor(ts / tfMs("5m")) * tfMs("5m");
  return makeHint({
    // no `side`: where the price goes from a level nobody knows, so its marker is no arrow
    ruleId: "H28", ts, symbol, tf: "5m", candleTime, eventId: `${symbol}:${HTF}:${kind}:${from}:${ts}`,
    payload: { symbol, level: kind, tf: HTF, from, to, price, pct: m5Pct, beyond: beyondPct, ...(strength !== undefined && { s: strength }) },
  });
}
