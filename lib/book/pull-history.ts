import { DEFAULTS } from "@/config/defaults";
import type { VanishedWall } from "./pull-watch";
import type { Wall } from "./walls";

const CFG = DEFAULTS.book.wall.repeat;

/**
 * How often Walls were pulled at each level over the last `book.wall.repeat.windowMin`: an order that is laid and taken
 * back again and again is shown as such while it still stands. The levels are prices, not bins, so another zoom keeps
 * the counts.
 */
export class PullHistory {
  private pulls: { wall: VanishedWall; at: number }[] = [];

  reset(): void {
    this.pulls = [];
  }

  /** `vanished`: what `PullWatch` reports; it repeats each report for a few seconds, and it counts once. */
  add(vanished: readonly VanishedWall[], now: number): void {
    this.pulls = this.pulls.filter((p) => now - p.at <= CFG.windowMin * 60_000);
    for (const wall of vanished) {
      if (!this.pulls.some((p) => p.wall === wall)) this.pulls.push({ wall, at: now });
    }
  }

  /** Pulls at the level of `wall`: on its side, in a bin that overlaps its own. */
  count({ side, from, to }: Pick<Wall, "side" | "from" | "to">): number {
    return this.pulls.filter(({ wall }) => wall.side === side && wall.from < to && from < wall.to).length;
  }
}
