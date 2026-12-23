import type { Side } from "@/lib/types";
import type { Outcomes } from "./barriers";
import { BAR_MS } from "./params";

/**
 * The baseline of PRD §12.3: the same entry on a random coin of the Universe at the same moment with the same d. In place of
 * one draw this has the average over all of them, which is what the draws would come to, without their noise. Only sums are
 * kept, so it takes the same memory for any number of coins.
 */
export class Baseline {
  private readonly sum: Float64Array;
  private readonly count: Uint8Array;

  /** For entries at the 5m opens of [from; to]. */
  constructor(private readonly from: number, to: number, private readonly variants: number) {
    const size = ((to - from) / BAR_MS + 1) * 2 * variants;
    this.sum = new Float64Array(size);
    this.count = new Uint8Array(size);
  }

  /** What a coin of the Universe gives at this entry. */
  add(entryTs: number, side: Side, { r }: Outcomes): void {
    const at = this.at(entryTs, side);
    for (let v = 0; v < this.variants; v++) {
      if (Number.isNaN(r[v])) continue;
      this.sum[at + v] += r[v];
      this.count[at + v]++;
    }
  }

  /** Average R of the coins added, but for the one that gave `own` itself; null when there is no other. */
  others(entryTs: number, side: Side, variant: number, own: number | null): number | null {
    const at = this.at(entryTs, side) + variant;
    const n = this.count[at] - (own === null ? 0 : 1);
    return n > 0 ? (this.sum[at] - (own ?? 0)) / n : null;
  }

  private at(entryTs: number, side: Side): number {
    return (((entryTs - this.from) / BAR_MS) * 2 + (side === "long" ? 0 : 1)) * this.variants;
  }
}
