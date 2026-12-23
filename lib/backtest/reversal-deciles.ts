import type { BacktestDecile, Side } from "@/lib/types";
import type { BreakTable, scorer } from "./break-table";
import { TradeStats } from "./compare";

/** Weights of E and the time they are looked at in. */
export interface ScoredSpan {
  score: ReturnType<typeof scorer>;
  span: { from: number; to: number };
}

/**
 * Deciles of E over the first structure break at every top, whatever its E (PRD §12.4): whether E predicts anything shows
 * only when the breaks it rejects are there too. Equal E is never split, so a decile may be missing.
 */
export function decilesOfE(breaks: BreakTable, spans: readonly ScoredSpan[], side: Side | null = null): BacktestDecile[] {
  const rows: { e: number; ts: number; netR: number; costR: number; take: boolean }[] = [];
  for (const { score, span } of spans) {
    breaks.tops(span.from, span.to, (coin, i) => {
      rows.push({ e: score(coin, i), ts: coin.ts[i], netR: coin.netR[i], costR: coin.costR[i], take: coin.outcome[i] === 1 });
    }, side);
  }
  rows.sort((a, b) => a.e - b.e);
  const out: { decile: number; from: number; to: number; stats: TradeStats }[] = [];
  let first = 0;
  rows.forEach(({ e, ts, netR, costR, take }, i) => {
    if (e !== rows[first].e) first = i;
    const decile = Math.floor((first * 10) / rows.length) + 1;
    let row = out.at(-1);
    if (row?.decile !== decile) out.push((row = { decile, from: e, to: e, stats: new TradeStats() }));
    row.to = e;
    row.stats.add(ts, netR, costR, take);
  });
  return out.map(({ stats, ...row }) => {
    const { n, hitRate, avgR, seR, grossR, grossSeR } = stats.value;
    return { ...row, n, hitRate, expectancyR: avgR, seR, grossR, grossSeR };
  });
}
