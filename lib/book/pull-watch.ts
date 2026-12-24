import { DEFAULTS } from "@/config/defaults";
import { binIndex } from "./bins";
import type { Wall, WallSide } from "./walls";

const CFG = DEFAULTS.hints.wall;
const WALL = DEFAULTS.book.wall;
const REPEAT = DEFAULTS.book.wall.repeat;

/**
 * A Wall most of whose USDT left the book at once, for H07 (PRD §11.3) and the count of pulls. The books say that price was not at its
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
  /** It had held its 30 s: only then H07 speaks of it. The others only count as pulls of their level (`PullHistory`). */
  confirmed: boolean;
}

/** One exchange's book at a bin of one side. */
export interface LevelPart {
  exchange: string;
  /** It holds orders in the bin. */
  holds: boolean;
  /** Bin of its best price on that side; null when the side is empty. */
  bestBin: number | null;
  /** The bin is inside what this book knows (its snapshot's coverage). */
  known: boolean;
}

export interface PullContext {
  /** Book time, exchange ms. */
  now: number;
  /** Bin step of the frame. */
  step: number;
  /** USDT of a bin of the frame, all books together. */
  usdt(side: WallSide, bin: number): number;
  /** Every live book of the source at each of `bins`, in one pass over the books. */
  parts(side: WallSide, bins: ReadonlySet<number>): (bin: number) => LevelPart[];
}

interface Sample {
  at: number;
  usdt: number;
  confirmed: boolean;
  /** USDT of the bins around it (`movePct`), its own in the middle: an order that only moved shows up there. */
  around: number[];
}

interface Watched {
  side: WallSide;
  from: number;
  to: number;
  price: number;
  bin: number;
  /** The Wall over the last `pulledSec`, oldest first; only from frames where it was a Wall. */
  samples: Sample[];
  /** Exchanges that held a part of it at the last frame. */
  holders: ReadonlySet<string>;
  /** Exchanges whose book reaches its bin. */
  knownBy: string;
  gone: { at: number; ref: Sample; leftUsdt: number } | null;
}

/**
 * Finds the pulled Walls: at least `hints.wall.pulledFrac` of a Wall gone within `hints.wall.pulledSec`. It is
 * a stricter question than the strip's «снята» (`WallTracker`), so it follows the exact bin of each Wall:
 * - a Wall has to stand `book.wall.repeat.minAgeSec` before it is watched; H07 takes only the confirmed ones;
 * - only Walls within `hints.wall.pulledNearPct` of the price are watched: farther ones come and go all the time;
 * - price at the level (the best price of a book that holds a part of the Wall is in its bin or past it) may have filled
 *   it, also on Bybit, whose trades the page does not see: the count starts over;
 * - a Wall that is back within `book.wall.graceSec` was only re-quoted, and one that turned up within `hints.wall.movePct`
 *   was moved;
 * - another zoom moves the bins, a new snapshot can leave the level out, and frames can stop for a while: the watch starts
 *   over.
 */
export class PullWatch {
  private watched: Watched[] = [];
  private reported: { wall: VanishedWall; at: number }[] = [];
  private step = 0;
  private last = -Infinity;

  reset(): void {
    this.watched = [];
    this.reported = [];
  }

  /** `walls`: those of this frame. Returns the vanished ones, each for `book.wall.pulledShowSec`. */
  update(walls: readonly Wall[], ctx: PullContext): VanishedWall[] {
    const { now, step } = ctx;
    if (step !== this.step) this.watched = [];
    if (now - this.last > CFG.maxGapMs) for (const w of this.watched) w.samples = [];
    this.step = step;
    this.last = now;
    /** Bins of the Walls of this frame → confirmed. */
    const near = { bid: new Map<number, boolean>(), ask: new Map<number, boolean>() };
    for (const { side, from, to, price, confirmed, ageSec, distPct } of walls) {
      if (ageSec < REPEAT.minAgeSec || distPct > CFG.pulledNearPct) continue;
      const bin = binIndex(price, step);
      near[side].set(bin, confirmed);
      if (this.watched.some((w) => w.side === side && w.bin === bin)) continue;
      this.watched.push({ side, from, to, price, bin, samples: [], holders: new Set(), knownBy: "", gone: null });
    }
    for (const side of ["bid", "ask"] as const) {
      const bins = new Set(this.watched.filter((w) => w.side === side).map((w) => w.bin));
      if (bins.size === 0) continue;
      const partsOf = ctx.parts(side, bins);
      this.watched = this.watched.filter((w) => w.side !== side || this.follow(w, partsOf(w.bin), near[side].get(w.bin), ctx));
    }
    // the books' clock can step back a little: such a report is still new
    this.reported = this.reported.filter((r) => now - r.at <= WALL.pulledShowSec * 1000);
    return this.reported.map((r) => r.wall);
  }

  /** One frame of one Wall (`confirmed`: undefined = no Wall there now); false when it needs no watching any more. */
  private follow(w: Watched, parts: readonly LevelPart[], confirmed: boolean | undefined, ctx: PullContext): boolean {
    const isWall = confirmed !== undefined;
    const { now, step } = ctx;
    const usdt = ctx.usdt(w.side, w.bin);
    const knownBy = parts.filter((p) => p.known).map((p) => p.exchange).join(",");
    if (w.knownBy !== "" && knownBy !== w.knownBy) return false;
    w.knownBy = knownBy;
    const span = Math.max(1, Math.round((w.price * CFG.movePct) / 100 / step));
    const around = () => Array.from({ length: 2 * span + 1 }, (_, i) => ctx.usdt(w.side, w.bin - span + i));

    if (w.gone) {
      const { ref, at, leftUsdt } = w.gone;
      if (usdt > ref.usdt * (1 - CFG.pulledFrac)) {
        w.gone = null;
        w.samples = [];
        return true;
      }
      if (now - at < WALL.graceSec * 1000) return true;
      const moved = around().some((sum, i) => i !== span && sum - ref.around[i] >= CFG.pulledFrac * (ref.usdt - leftUsdt));
      if (!moved) {
        this.reported.push({ wall: { side: w.side, from: w.from, to: w.to, price: w.price, usdt: ref.usdt, leftUsdt, wholeAt: ref.at, goneAt: at, confirmed: ref.confirmed }, at: now });
      }
      return false;
    }

    const reached = parts.some((p) => (p.holds || w.holders.has(p.exchange))
      && (p.bestBin === null || (w.side === "bid" ? p.bestBin <= w.bin : p.bestBin >= w.bin)));
    w.holders = new Set(parts.filter((p) => p.holds).map((p) => p.exchange));
    w.samples = reached ? [] : w.samples.filter((s) => s.at <= now && now - s.at <= CFG.pulledSec * 1000);
    // the newest of the largest: the window the trades are checked over is no longer than it has to be
    const ref = w.samples.reduce<Sample | null>((max, s) => (max && max.usdt > s.usdt ? max : s), null);
    if (ref && usdt <= ref.usdt * (1 - CFG.pulledFrac)) {
      w.gone = { at: now, ref, leftUsdt: usdt };
      return true;
    }
    if (isWall && !reached) w.samples.push({ at: now, usdt, confirmed, around: around() });
    return isWall || w.samples.length > 0;
  }
}
