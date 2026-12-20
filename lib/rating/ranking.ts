// PRD §10.6 step 5: SR smoothed by an EMA between recalculations, and an order that only changes when a row beats
// its neighbour by more than the hysteresis, so the list does not jump on small changes.

export interface RankInput {
  symbol: string;
  /** SR of this recalculation, before smoothing. */
  srRaw: number;
  /** Tie-breakers: s_eff, then the 24h turnover. */
  eff: number;
  turnover: number;
}

export interface Ranked extends RankInput {
  /** The smoothed SR the order is built on. */
  sr: number;
}

const compare = (a: Ranked, b: Ranked) =>
  b.sr - a.sr || b.eff - a.eff || b.turnover - a.turnover || a.symbol.localeCompare(b.symbol);

export class RatingRanker {
  private readonly smoothed = new Map<string, number>();
  private order: string[] = [];

  constructor(private readonly alpha: number, private readonly hysteresis: number) {}

  /**
   * One recalculation: symbols missing from `rows` leave (and start fresh if they come back). A new symbol takes its
   * place by the full comparison (SR, then s_eff, then turnover); after that a row passes the one above it only when
   * its SR is higher by more than the hysteresis.
   */
  update(rows: readonly RankInput[]): Ranked[] {
    const bySymbol = new Map<string, Ranked>();
    for (const r of rows) {
      const prev = this.smoothed.get(r.symbol);
      const sr = prev === undefined ? r.srRaw : this.alpha * r.srRaw + (1 - this.alpha) * prev;
      bySymbol.set(r.symbol, { ...r, sr });
    }
    this.smoothed.clear();
    for (const [symbol, r] of bySymbol) this.smoothed.set(symbol, r.sr);

    const list: Ranked[] = this.order.filter((s) => bySymbol.has(s)).map((s) => bySymbol.get(s)!);
    const known = new Set(this.order);
    const fresh = [...bySymbol.values()].filter((r) => !known.has(r.symbol)).sort(compare);
    for (const r of fresh) {
      const at = list.findIndex((x) => compare(r, x) < 0);
      list.splice(at === -1 ? list.length : at, 0, r);
    }
    // bubble passes with the dead band: at most n passes, each moves a strong row up past weaker neighbours
    for (let pass = 0; pass < list.length; pass++) {
      let swapped = false;
      for (let i = 0; i + 1 < list.length; i++) {
        if (list[i + 1].sr - list[i].sr > this.hysteresis) {
          [list[i], list[i + 1]] = [list[i + 1], list[i]];
          swapped = true;
        }
      }
      if (!swapped) break;
    }
    this.order = list.map((r) => r.symbol);
    return list;
  }
}
