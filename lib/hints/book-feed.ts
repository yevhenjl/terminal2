import { DEFAULTS } from "@/config/defaults";
import type { BookFrame } from "@/lib/book/order-book";
import type { VanishedWall } from "@/lib/book/pull-watch";
import type { Wall, WallSide } from "@/lib/book/walls";

const CFG = DEFAULTS.hints;
const REPEAT = DEFAULTS.book.wall.repeat;

/** What the book rules read of the chart's order book. */
export interface BookReading {
  /** Walls that have held their 30 s. */
  walls: readonly Wall[];
  /** Walls near the price that stand where Walls were pulled again and again; a repeated one need not have held its 30 s. */
  repeated: readonly Wall[];
  /** Walls that had held their 30 s and left the book in the last few seconds with price away from them. */
  vanished: readonly VanishedWall[];
  /** Imbalance of the ±`hints.imbalance.bandPct` band, and for how long it has been past the threshold on this side; null when unknown. */
  imbalance: { value: number; heldMs: number } | null;
}

/**
 * The strip's book frames (≤ 5 a second) for the book rules, which run once a second. Only what is on the screen counts:
 * no reading while the strip is hidden, a book of the source is not live, or the frames stopped (a hidden tab).
 */
export class BookFeed {
  private frame: BookFrame | null = null;
  private at = 0;
  /** Since when the imbalance has been past the threshold without a break, and on which side. */
  private run: { side: number; since: number } | null = null;

  /** `now`: our clock, ms; null = no book on the chart any more. */
  update(frame: BookFrame | null, now: number): void {
    const before = this.frame;
    const gap = now - this.at > CFG.bookDesyncSec * 1000;
    if (frame?.symbol !== before?.symbol || frame?.source !== before?.source || gap) this.run = null;
    this.frame = frame?.status === "live" ? frame : null;
    this.at = now;
    const value = this.frame && bandValue(this.frame);
    if (value === null || Math.abs(value) < CFG.imbalance.min) this.run = null;
    else if (this.run?.side !== Math.sign(value)) this.run = { side: Math.sign(value), since: now };
  }

  read(symbol: string, now: number): BookReading | null {
    const { frame } = this;
    if (!frame || frame.symbol !== symbol || now - this.at > CFG.bookDesyncSec * 1000) return null;
    const value = bandValue(frame);
    return {
      walls: frame.walls.filter((w) => w.confirmed),
      repeated: frame.walls.filter((w) => w.pulls >= REPEAT.minPulls && w.ageSec >= REPEAT.minAgeSec && w.distPct <= CFG.wall.pulledNearPct),
      vanished: frame.vanished.filter((w) => w.confirmed),
      imbalance: value === null ? null : { value, heldMs: this.run ? now - this.run.since : 0 },
    };
  }
}

export type FilledBetween = (side: WallSide, from: number, to: number, sinceMs: number, untilMs: number) => number;

/** The Walls no trade hit from just before they were last whole until they were gone (H07 «без сделок по уровню»). */
export function withoutTrades(vanished: readonly VanishedWall[], filledBetween: FilledBetween): VanishedWall[] {
  return vanished.filter((w) => filledBetween(w.side, w.from, w.to, w.wholeAt - CFG.wall.tradeSlackMs, w.goneAt) === 0);
}

/** Null also when no book reaches the edge of the band: a part of ±0.5% is not ±0.5%. */
function bandValue(frame: BookFrame): number | null {
  const band = frame.imbalance.find((b) => b.pct === CFG.imbalance.bandPct);
  return band && !band.partial ? band.value : null;
}
