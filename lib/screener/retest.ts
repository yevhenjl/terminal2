// «Ретест»: the price has left what it broke and is back at it. Two watches for Telegram (PRD §13.2): the level of a
// confirmed Breakout, and the broken 4h Sloping Lines of the Universe. Nothing of it is shown on the page.

import { DEFAULTS } from "@/config/defaults";
import { periodStart } from "@/lib/levels/period";
import { findSloping, linePrice, shownSloping, type SlopingLine } from "@/lib/levels/sloping";
import { consoleLogger, type Logger } from "@/lib/log";
import type { Candle, HtfTF, Side } from "@/lib/types";

const LEVEL = DEFAULTS.screener.levelRetest;
const SLOPING = DEFAULTS.screener.slopingRetest;
const LINES = DEFAULTS.levels.sloping;
const HTF = "4h" satisfies HtfTF;

/** `side`: where the former break went, up (`long`) or down; `price`: of the level or of the line now. */
export type Retest = { symbol: string; side: Side; price: number } & ({ kind: "level" } | { kind: "sloping"; touches: number });

/** A live price of a symbol; null when it did not come from the stream since its last gap. */
export type LivePrice = (symbol: string) => number | null;

/**
 * Whether this look is the first one at it, after a start or a gap of the stream: a price found at the level then may
 * have been told already, or have been far through it in between.
 */
const isFirstLook = (lookedAt: number | null, gapEndedAt: number) => lookedAt === null || lookedAt < gapEndedAt;

export interface ConfirmedBreakout {
  id: string;
  symbol: string;
  side: Side;
  level: number;
  /** ATR₁₄ of 15m, frozen with the Breakout. */
  atr: number;
  confirmedAt: number;
}

interface LevelState extends ConfirmedBreakout {
  left: boolean;
  lookedAt: number | null;
  /** Taken back from the journal: whether the price had left the level before the restart is not known. */
  restored: boolean;
}

/**
 * The level of each confirmed Breakout, kept after its row has expired: the price leaves it in the direction of the break
 * and comes back, once. Pure of the clock: time comes in as `ts`.
 */
export class LevelRetestWatch {
  private readonly items = new Map<string, LevelState>();

  add(breakout: ConfirmedBreakout): void {
    if (!this.items.has(breakout.id)) this.items.set(breakout.id, { ...breakout, left: false, lookedAt: null, restored: false });
  }

  /** The confirmed Breakouts of the journal, after a restart. */
  restore(breakouts: readonly ConfirmedBreakout[]): void {
    for (const b of breakouts) if (!this.items.has(b.id)) this.items.set(b.id, { ...b, left: false, lookedAt: null, restored: true });
  }

  step(ts: number, gapEndedAt: number, priceOf: LivePrice): Retest[] {
    const out: Retest[] = [];
    for (const [id, item] of this.items) {
      if (ts - item.confirmedAt >= LEVEL.hours * 3_600_000) {
        this.items.delete(id);
        continue;
      }
      const price = priceOf(item.symbol);
      if (price === null) continue;
      const first = isFirstLook(item.lookedAt, gapEndedAt);
      item.lookedAt = ts;
      // how far beyond the level in the direction of the break, ATR
      const away = ((item.side === "long" ? 1 : -1) * (price - item.level)) / item.atr;
      const at = Math.abs(away) <= LEVEL.nearAtr;
      if (away < -LEVEL.failAtr) this.items.delete(id);
      else if (first && at && (item.left || item.restored)) this.items.delete(id);
      else if (item.left && at) {
        this.items.delete(id);
        out.push({ kind: "level", symbol: item.symbol, side: item.side, price: item.level });
      } else if (away >= LEVEL.leaveAtr) item.left = true;
    }
    return out;
  }
}

interface LineState {
  line: SlopingLine;
  left: boolean;
}

interface SymbolLines {
  /** Open time of the 4h period the lines were loaded for; −∞ before the first load. */
  periodT: number;
  lines: Map<string, LineState>;
  /** When the coin was last looked at, with lines or without: a line found by a later load is not at its first look. */
  lookedAt: number | null;
  loading: boolean;
  retryAt: number;
}

export interface SlopingRetestWatchOptions {
  loadKlines: (symbol: string, tf: HtfTF, limit: number) => Promise<Candle[]>;
  /** Exchange time, ms. */
  now: () => number;
  log?: Logger;
}

/**
 * The broken 4h Sloping Lines of the given coins, by the same functions and thresholds as H30 on the chart: the price
 * has left the line (by the candles, or by live prices since) and is at it again. Told once a line. The candles of a
 * coin are loaded once per 4h period, a few coins at a time.
 */
export class SlopingRetestWatch {
  private readonly symbols = new Map<string, SymbolLines>();
  /** `SYMBOL:line key` → when it was told. Outlives a coin that leaves the list and comes back. */
  private readonly told = new Map<string, number>();
  private inFlight = 0;
  private readonly log: Logger;

  constructor(private readonly opts: SlopingRetestWatchOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  /** One second. An empty set of coins loads nothing and forgets the lines. */
  step(ts: number, coins: ReadonlySet<string>, gapEndedAt: number, priceOf: LivePrice): Retest[] {
    for (const symbol of this.symbols.keys()) if (!coins.has(symbol)) this.symbols.delete(symbol);
    for (const [key, at] of this.told) if (ts - at > SLOPING.memoryHours * 3_600_000) this.told.delete(key);
    // the closing kline of the last period is final a little after the new one opens
    const periodT = periodStart(HTF, ts - SLOPING.reloadDelaySec * 1000);
    const out: Retest[] = [];
    for (const symbol of coins) {
      let state = this.symbols.get(symbol);
      if (!state) this.symbols.set(symbol, (state = { periodT: -Infinity, lines: new Map(), lookedAt: null, loading: false, retryAt: 0 }));
      // lines of the period before may have been dropped by the close: they wait for the new candles
      if (state.periodT < periodT) this.load(symbol, state, periodT, ts);
      else this.look(symbol, state, ts, gapEndedAt, priceOf(symbol), out);
    }
    return out;
  }

  private look(symbol: string, coin: SymbolLines, ts: number, gapEndedAt: number, price: number | null, out: Retest[]): void {
    if (price === null) return;
    const first = isFirstLook(coin.lookedAt, gapEndedAt);
    coin.lookedAt = ts;
    for (const [key, state] of coin.lines) {
      const id = `${symbol}:${key}`;
      if (this.told.has(id)) continue;
      const { edge, atr, touches } = state.line;
      const side: Side = edge === "high" ? "long" : "short";
      const at = linePrice(state.line, ts);
      const away = (side === "long" ? 1 : -1) * (price - at);
      if (state.left && Math.abs(away) <= LINES.nearAtr * atr) {
        this.told.set(id, ts);
        if (!first) out.push({ kind: "sloping", symbol, side, price: Number(at.toPrecision(6)), touches });
      } else if (away >= LINES.leaveAtr * atr) state.left = true;
    }
  }

  private load(symbol: string, state: SymbolLines, periodT: number, ts: number): void {
    if (state.loading || ts < state.retryAt || this.inFlight >= SLOPING.concurrency) return;
    state.loading = true;
    this.inFlight++;
    void this.opts.loadKlines(symbol, HTF, LINES.historyBars)
      .then((candles) => {
        const found = findSloping(candles.filter((c) => c.t < periodT));
        const broken = shownSloping(found, candles, candles.at(-1)?.c ?? 0).filter((l) => l.brokenAt !== null);
        state.lines = new Map(broken.map((line) => {
          return [line.key, { line, left: line.left || (state.lines.get(line.key)?.left ?? false) }];
        }));
        state.periodT = periodT;
      })
      .catch((error: unknown) => {
        state.retryAt = this.opts.now() + SLOPING.retrySec * 1000;
        this.log.info("sloping retest: 4h candles not loaded, trying again", { symbol, error: String(error) });
      })
      .finally(() => {
        state.loading = false;
        this.inFlight--;
      });
  }
}
