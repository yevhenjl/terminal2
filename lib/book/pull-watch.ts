import { DEFAULTS } from "@/config/defaults";
import type { Wall, WallSide } from "./walls";

const CFG = DEFAULTS.hints.wall;
const WALL = DEFAULTS.book.wall;

/**
 * A confirmed Wall most of whose USDT left the book at once, for H07 (PRD §11.3). The books say that price was not at its
 * level meanwhile; whether trades hit it is for the page to tell, which has them.
 */
export interface VanishedWall {
  side: WallSide;
  /** The bin the Wall stood in, chart units. */
  from: number;
  to: number;
  price: number;
  /** What it held before and what is left of it, USDT. */
  usdt: number;
  leftUsdt: number;
  /** Book time (exchange ms) it was last seen whole, and found gone. */
  wholeAt: number;
  goneAt: number;
}

/** What one exchange's book holds in a price range of one side. */
export interface LevelPart {
  exchange: string;
  usdt: number;
  /** Best price of that side in this book, chart units; null when the side is empty. */
  best: number | null;
  /** The range is inside what this book knows (its snapshot's coverage). */
  known: boolean;
}

export interface PullContext {
  /** Book time, exchange ms. */
  now: number;
  /** Every live book of the source, `from ≤ price < to` of `side`. */
  level(side: WallSide, from: number, to: number): LevelPart[];
}

interface Watched {
  side: WallSide;
  from: number;
  to: number;
  price: number;
  /** The Wall's size over the last `pulledSec`, oldest first; only from frames where it was a Wall. */
  samples: { at: number; usdt: number }[];
  /** Exchanges that held a part of it at the last frame. */
  holders: ReadonlySet<string>;
  /** Exchanges whose book reaches its bin. */
  knownBy: string;
  gone: { at: number; ref: { at: number; usdt: number }; leftUsdt: number } | null;
}

/**
 * Finds the Walls of H07: at least `hints.wall.pulledFrac` of a confirmed Wall gone within `hints.wall.pulledSec`. It is
 * a stricter question than the strip's «снята» (`WallTracker`), so it follows the exact price range of each Wall:
 * - price at the level (the best price of a book that holds a part of the Wall is in its bin or past it) may have filled
 *   it, also on Bybit, whose trades the page does not see: the count starts over;
 * - a Wall that is back within `book.wall.graceSec` was only re-quoted;
 * - another zoom moves the bins, and a new snapshot can leave the level out: both start the watch over.
 */
export class PullWatch {
  private watched: Watched[] = [];
  private reported: { wall: VanishedWall; at: number }[] = [];

  reset(): void {
    this.watched = [];
    this.reported = [];
  }

  /** `walls`: those of this frame. Returns the vanished ones, each for `book.wall.pulledShowSec`. */
  update(walls: readonly Wall[], { now, level }: PullContext): VanishedWall[] {
    for (const wall of walls) {
      if (!wall.confirmed) continue;
      const { side, from, to, price } = wall;
      if (this.watched.some((w) => w.side === side && w.from === from && w.to === to)) continue;
      this.watched = this.watched.filter((w) => w.side !== side || w.to <= from || w.from >= to);
      this.watched.push({ side, from, to, price, samples: [], holders: new Set(), knownBy: "", gone: null });
    }
    this.watched = this.watched.filter((w) => {
      const parts = level(w.side, w.from, w.to);
      const isWall = walls.some((x) => x.confirmed && x.side === w.side && x.from === w.from && x.to === w.to);
      return this.follow(w, parts, isWall, now);
    });
    this.reported = this.reported.filter((r) => now >= r.at && now - r.at <= WALL.pulledShowSec * 1000);
    return this.reported.map((r) => r.wall);
  }

  /** One frame of one Wall; false when it needs no watching any more. */
  private follow(w: Watched, parts: readonly LevelPart[], isWall: boolean, now: number): boolean {
    const usdt = parts.reduce((sum, p) => sum + p.usdt, 0);
    const knownBy = parts.filter((p) => p.known).map((p) => p.exchange).join(",");
    if (w.knownBy !== "" && knownBy !== w.knownBy) return false;
    w.knownBy = knownBy;

    if (w.gone) {
      if (usdt > w.gone.ref.usdt * (1 - CFG.pulledFrac)) {
        w.gone = null;
        w.samples = [];
      } else if (now - w.gone.at >= WALL.graceSec * 1000) {
        const { ref, at, leftUsdt } = w.gone;
        this.reported.push({ wall: { side: w.side, from: w.from, to: w.to, price: w.price, usdt: ref.usdt, leftUsdt, wholeAt: ref.at, goneAt: at }, at: now });
        return false;
      }
      return true;
    }

    const reached = parts.some((p) => (p.usdt > 0 || w.holders.has(p.exchange))
      && (p.best === null || (w.side === "bid" ? p.best < w.to : p.best >= w.from)));
    w.holders = new Set(parts.filter((p) => p.usdt > 0).map((p) => p.exchange));
    w.samples = reached ? [] : w.samples.filter((s) => s.at <= now && now - s.at <= CFG.pulledSec * 1000);
    // the newest of the largest: the window the trades are checked over is no longer than it has to be
    const ref = w.samples.reduce<Watched["samples"][number] | null>((max, s) => (max && max.usdt > s.usdt ? max : s), null);
    if (ref && usdt <= ref.usdt * (1 - CFG.pulledFrac)) {
      w.gone = { at: now, ref, leftUsdt: usdt };
      return true;
    }
    if (isWall && !reached) w.samples.push({ at: now, usdt });
    return isWall || w.samples.length > 0;
  }
}
