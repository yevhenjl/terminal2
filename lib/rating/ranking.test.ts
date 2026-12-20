import { describe, expect, test } from "vitest";
import { RatingRanker, type RankInput } from "./ranking";

const r = (symbol: string, srRaw: number, eff = 0.5, turnover = 1e8): RankInput => ({ symbol, srRaw, eff, turnover });
const order = (rows: { symbol: string }[]) => rows.map((x) => x.symbol);

describe("RatingRanker", () => {
  test("first pass: by SR, ties by s_eff then turnover", () => {
    const ranker = new RatingRanker(0.3, 2);
    const out = ranker.update([r("A", 50), r("B", 60), r("C", 50, 0.9), r("D", 50, 0.5, 2e8)]);
    expect(order(out)).toEqual(["B", "C", "D", "A"]);
  });

  test("EMA smoothing with α = 0.3: 0.3 · 60 + 0.7 · 50 = 53", () => {
    const ranker = new RatingRanker(0.3, 2);
    ranker.update([r("A", 50)]);
    expect(ranker.update([r("A", 60)])[0].sr).toBeCloseTo(53, 9);
  });

  test("stable under small changes: a neighbour must be more than 2 points ahead to pass", () => {
    const ranker = new RatingRanker(1, 2); // no smoothing, to test the band alone
    expect(order(ranker.update([r("A", 50), r("B", 49)]))).toEqual(["A", "B"]);
    expect(order(ranker.update([r("A", 50), r("B", 52)]))).toEqual(["A", "B"]); // +2, not more
    expect(order(ranker.update([r("A", 50), r("B", 51.9)]))).toEqual(["A", "B"]);
    expect(order(ranker.update([r("A", 50), r("B", 52.1)]))).toEqual(["B", "A"]);
    // and back only past the band too
    expect(order(ranker.update([r("A", 51), r("B", 50)]))).toEqual(["B", "A"]);
  });

  test("a strong row climbs past several weaker ones; a new row takes its place by SR", () => {
    const ranker = new RatingRanker(1, 2);
    ranker.update([r("A", 60), r("B", 50), r("C", 40)]);
    expect(order(ranker.update([r("A", 60), r("B", 50), r("C", 70)]))).toEqual(["C", "A", "B"]);
    expect(order(ranker.update([r("A", 60), r("B", 50), r("C", 70), r("N", 55)]))).toEqual(["C", "A", "N", "B"]);
  });

  test("a symbol that leaves forgets its smoothing", () => {
    const ranker = new RatingRanker(0.3, 2);
    ranker.update([r("A", 50)]);
    ranker.update([]);
    expect(ranker.update([r("A", 80)])[0].sr).toBe(80);
  });
});

test("a symbol missing for a few recalculations keeps its smoothing within the grace", () => {
  const ranker = new RatingRanker(0.3, 2, 2);
  ranker.update([r("A", 50)]);
  ranker.update([]);
  ranker.update([]);
  expect(ranker.update([r("A", 60)])[0].sr).toBeCloseTo(53, 9); // missed twice: still smoothed
  ranker.update([]);
  ranker.update([]);
  ranker.update([]);
  expect(ranker.update([r("A", 80)])[0].sr).toBe(80); // missed three times: starts fresh
});
