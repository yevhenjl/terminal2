import { expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { BarrierSimulator, type Barriers } from "./barriers";
import { packMinutes } from "./history";
import { metricsOf } from "./metrics";
import { GRID } from "./params";
import { madeUpMinutes } from "./testing/market";

const MIN_MS = 60_000;
const START = Date.parse("2026-11-10T00:00:00Z");
const ENTRY = START + 100 * MIN_MS;
const FREE: Barriers = { kTp: 1, kSl: 1, horizonBars: 2, execution: "takerTaker", feeBps: 0, makerFeeBps: 0, slippageBps: 0 };

type Ohlc = [o: number, h: number, l: number, c: number];

/** Before the entry every 5m candle is 99…101 around 100: ATR₅ = 2. From the entry on the minutes given, then flat. */
function market(after: Ohlc[], count = 200): Candle[] {
  return Array.from({ length: count }, (_, i) => {
    const [o, h, l, c] = i < 100 ? [100, 101, 99, 100] : (after[i - 100] ?? [100, 100, 100, 100]);
    return { t: START + i * MIN_MS, o, h, l, c, v: 1, qv: 100, takerBuyQv: 50, trades: 1, closed: true };
  });
}
const trade = (minutes: Candle[], side: "long" | "short", params = FREE, signalTs = ENTRY - 1000) =>
  new BarrierSimulator(packMinutes(minutes), [params]).trade("AUSDT", { event: "e", side, signalTs, strength: 70 });

test("entry at the next 5m open, take at +1·ATR₅", () => {
  expect(trade(market([[100, 101, 99.5, 101], [101, 102, 101, 102]]), "long")).toEqual({
    symbol: "AUSDT", event: "e", side: "long", signalTs: ENTRY - 1000, entryTs: ENTRY, entry: 100, atr: 2,
    exitTs: ENTRY + 2 * MIN_MS, exit: 102, outcome: 1, r: 1, strength: 70,
  });
  // the same way down is the short's take
  expect(trade(market([[100, 101, 98, 99]]), "short")).toMatchObject({ exit: 98, outcome: 1, r: 1 });
});

test("a Signal on the very boundary enters at the open of the candle that begins there, a second later at the next one", () => {
  expect(trade(market([]), "long", FREE, ENTRY)).toMatchObject({ entryTs: ENTRY });
  expect(trade(market([]), "long", FREE, ENTRY + 1000)).toMatchObject({ entryTs: ENTRY + 5 * MIN_MS });
});

test("both barriers in one minute count as the stop", () => {
  for (const side of ["long", "short"] as const) {
    expect(trade(market([[100, 102, 98, 101]]), side)).toMatchObject({ outcome: -1, r: -1, exit: side === "long" ? 98 : 102 });
  }
});

test("a minute that opens beyond the stop closes the trade at its open, one beyond the take at the take", () => {
  expect(trade(market([[100, 100, 100, 100], [96, 97, 95, 96]]), "long")).toMatchObject({ exit: 96, outcome: -1, r: -2 });
  expect(trade(market([[100, 100, 100, 100], [105, 106, 104, 105]]), "long")).toMatchObject({ exit: 102, outcome: 1, r: 1 });
});

test("the time limit closes at the last close, and costs come off every outcome", () => {
  const minutes = market([...Array.from({ length: 9 }, (): Ohlc => [100, 100.5, 99.5, 100]), [100, 101, 100, 101], [101, 110, 90, 101]]);
  expect(trade(minutes, "long")).toMatchObject({ exitTs: ENTRY + 10 * MIN_MS, exit: 101, outcome: 0, r: 0.5 });
  // c = 2 × 5 + 3 = 13 bps of 100 = 0.13, of a risk of 2
  const paid = trade(minutes, "long", { ...FREE, feeBps: 5, slippageBps: 3 });
  expect(paid).toMatchObject({ outcome: 0 });
  expect((paid as { r: number }).r).toBeCloseTo(0.5 - 0.065, 12);
  // R is the risk to the stop: half the stop distance doubles it
  expect(trade(minutes, "long", { ...FREE, kSl: 0.5 })).toMatchObject({ outcome: 0, r: 1 });
});

test("no trade without its whole time in the history, even if a barrier came first", () => {
  const taken: Ohlc[] = [[100, 103, 100, 103]];
  expect(trade(market(taken, 109), "long")).toBe("unfinished");
  expect(trade(market(taken, 110), "long")).toMatchObject({ outcome: 1 });
  expect(trade(market(taken).filter((_, i) => i !== 105), "long")).toBe("hole");
  expect(trade(market(taken).filter((_, i) => i !== 100), "long")).toBe("hole");
  // ATR₅ needs 14 closed 5m candles
  expect(trade(market(taken).slice(30), "long")).toMatchObject({ outcome: 1 });
  expect(trade(market(taken).slice(35), "long")).toBe("noAtr");
});

test("break-even share: the numbers of PRD §12.3, and barriers of different size", () => {
  const costs = { ...FREE, feeBps: 5, slippageBps: 3 };
  const at = (atr: number) => ({ event: "impulse5m", symbol: "AUSDT", side: "long" as const, signalTs: 0, entryTs: 0, exitTs: MIN_MS, entry: 100, exit: 101, strength: null, atr, outcome: 1 as const, r: 1 });
  expect(metricsOf([at(0.3)], costs).breakEvenHitRate).toBeCloseTo(0.7167, 4);
  expect(metricsOf([at(0.5)], costs).breakEvenHitRate).toBeCloseTo(0.63, 10);
  expect(metricsOf([at(1)], { ...FREE, kTp: 2 }).breakEvenHitRate).toBeCloseTo(1 / 3, 10);
  // the stop and the take of a Trade Plan: its own distances, whatever k·ATR₅ is
  expect(metricsOf([at(1)], costs, () => ({ risk: 2, reward: 1 }))).toMatchObject({ breakEvenHitRate: expect.closeTo(2.13 / 3, 10), costR: expect.closeTo(0.065, 10) });
});

const MAKER: Barriers = { ...FREE, execution: "makerEntry" };

test("maker entry: filled in the first of 3 minutes whose price goes through the open, not when it only touches it", () => {
  const up: Ohlc = [100, 101, 100, 100.5]; // comes back to the limit and no further
  const through: Ohlc = [100, 101, 99.9, 100.5];
  const take: Ohlc = [101, 102, 101, 102];
  expect(trade(market([through, take]), "long", MAKER)).toEqual({
    symbol: "AUSDT", event: "e", side: "long", signalTs: ENTRY - 1000, entryTs: ENTRY, entry: 100, atr: 2,
    exitTs: ENTRY + 2 * MIN_MS, exit: 102, outcome: 1, r: 1, strength: 70,
  });
  expect(trade(market([up, up, through, take]), "long", MAKER)).toMatchObject({ entryTs: ENTRY + 2 * MIN_MS, entry: 100, outcome: 1 });
  expect(trade(market([up, up, up, through, take]), "long", MAKER)).toBe("unfilled");
  // the short sells above the open
  expect(trade(market([[100, 100, 99, 99.5], [99.5, 100.1, 99, 99], [99, 99, 98, 98]]), "short", MAKER))
    .toMatchObject({ entryTs: ENTRY + MIN_MS, entry: 100, exitTs: ENTRY + 3 * MIN_MS, exit: 98, outcome: 1 });
});

test("maker entry: a move before the fill is not its own, and a coin that runs away gives no trade", () => {
  // the taker has its take in the first minute, the order is never filled
  const away: Ohlc[] = [[100, 102.5, 100, 102.5], [102.5, 104, 102, 104], [104, 105, 103, 105]];
  expect(trade(market(away), "long")).toMatchObject({ outcome: 1 });
  expect(trade(market(away), "long", MAKER)).toBe("unfilled");
  // up to the take, then back through the limit: that take came first
  expect(trade(market([[100, 102.5, 100, 102], [102, 102, 99.5, 100]]), "long", MAKER)).toMatchObject({ entryTs: ENTRY + MIN_MS, outcome: 0, r: 0 });
});

test("maker entry: of the minute of the fill only the close proves a take, but its worst price does the stop", () => {
  expect(trade(market([[100, 103, 99.9, 101]]), "long", MAKER)).toMatchObject({ outcome: 0 });
  expect(trade(market([[100, 103, 99.9, 102.5]]), "long", MAKER)).toMatchObject({ entryTs: ENTRY, exitTs: ENTRY + MIN_MS, exit: 102, outcome: 1 });
  expect(trade(market([[100, 103, 98, 102.5]]), "long", MAKER)).toMatchObject({ exit: 98, outcome: -1, r: -1 });
});

test("maker entry: its costs are the maker's fee in, the taker's out and the slippage; the time limit does not move with the fill", () => {
  const minutes = market([[100, 100.5, 100, 100.5], [100.5, 100.5, 99.9, 100], ...Array.from({ length: 7 }, (): Ohlc => [100, 100.5, 99.5, 100]), [100, 101, 100, 101], [101, 110, 90, 101]]);
  const paid = trade(minutes, "long", { ...MAKER, feeBps: 5, makerFeeBps: 2, slippageBps: 3 }) as { r: number };
  expect(paid).toMatchObject({ entryTs: ENTRY + MIN_MS, exitTs: ENTRY + 10 * MIN_MS, exit: 101, outcome: 0 });
  expect(paid.r).toBeCloseTo(0.5 - 0.05, 12); // 0.10 of a risk of 2
});

test("the grid gives with every cell what a run with the settings of that cell would", () => {
  const minutes = packMinutes(madeUpMinutes(START, 3000, 3));
  const costs = { feeBps: 5, makerFeeBps: 2, slippageBps: 3 };
  const variants = GRID.map((cell) => ({ ...cell, ...costs }));
  expect(variants).toHaveLength(36);
  const grid = new BarrierSimulator(minutes, variants);
  const alone = variants.map((v) => new BarrierSimulator(minutes, [v]));
  const out = { r: new Float32Array(36), outcome: new Int8Array(36) };
  const seen = new Set<string>();
  for (let at = START + 100 * MIN_MS; at < START + 2800 * MIN_MS; at += 5 * MIN_MS) {
    for (const side of ["long", "short"] as const) {
      expect(grid.outcomes(at, side, out)).toBeNull();
      alone.forEach((simulator, i) => {
        const one = simulator.trade("AUSDT", { event: "e", side, signalTs: at, strength: null });
        if (typeof one === "string") {
          expect([one, out.r[i], out.outcome[i]]).toEqual(["unfilled", NaN, 0]);
          seen.add(one);
        } else {
          expect([out.r[i], out.outcome[i]]).toEqual([Math.fround(one.r), one.outcome]);
          seen.add(`${variants[i].execution} ${one.outcome}`);
        }
      });
    }
  }
  expect(seen.size).toBe(7); // every outcome of both executions, and orders that were not filled
});

test("an event counts for no variant when the longest one is not over", () => {
  const minutes = packMinutes(market([[100, 103, 100, 103]], 129));
  const long = { ...FREE, horizonBars: 6 };
  const out = { r: new Float32Array(2), outcome: new Int8Array(2) };
  expect(new BarrierSimulator(minutes, [FREE, long]).outcomes(ENTRY, "long", out)).toBe("unfinished");
  expect(new BarrierSimulator(minutes, [FREE]).outcomes(ENTRY, "long", out)).toBeNull();
});
