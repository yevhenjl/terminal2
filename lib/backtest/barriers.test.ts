import { expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { BarrierSimulator, breakEven, type Barriers } from "./barriers";
import { packMinutes } from "./history";

const MIN_MS = 60_000;
const START = Date.parse("2026-11-10T00:00:00Z");
const ENTRY = START + 100 * MIN_MS;
const FREE: Barriers = { kTp: 1, kSl: 1, horizonBars: 2, feeBps: 0, slippageBps: 0 };

type Ohlc = [o: number, h: number, l: number, c: number];

/** Before the entry every 5m candle is 99…101 around 100: ATR₅ = 2. From the entry on the minutes given, then flat. */
function market(after: Ohlc[], count = 200): Candle[] {
  return Array.from({ length: count }, (_, i) => {
    const [o, h, l, c] = i < 100 ? [100, 101, 99, 100] : (after[i - 100] ?? [100, 100, 100, 100]);
    return { t: START + i * MIN_MS, o, h, l, c, v: 1, qv: 100, takerBuyQv: 50, trades: 1, closed: true };
  });
}
const trade = (minutes: Candle[], side: "long" | "short", params = FREE, signalTs = ENTRY - 1000) =>
  new BarrierSimulator(packMinutes(minutes)).trade("AUSDT", { event: "e", side, signalTs, strength: 70 }, params);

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
  expect(breakEven({ entry: 100, atr: 0.3 }, costs)).toBeCloseTo(0.7167, 4);
  expect(breakEven({ entry: 100, atr: 0.5 }, costs)).toBeCloseTo(0.63, 10);
  expect(breakEven({ entry: 100, atr: 1 }, { ...FREE, kTp: 2 })).toBeCloseTo(1 / 3, 10);
});
