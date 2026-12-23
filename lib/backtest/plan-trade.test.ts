import { expect, test } from "vitest";
import { PLAN_MIN, PLAN_VARIANTS, tradePlanned, type PlanPrices, type PlanVariant } from "./plan-trade";

type Ohlc = [o: number, h: number, l: number, c: number];

/** A long at 100 with 2 to the stop; the limit order waits at 99. */
const LONG: PlanPrices = { side: "long", entry: 100, sl: 98, tp: [101, 102, 103], limit: 99 };
const COST = 0.001; // 0.1 of the price, 0.05R of the market entry
const [WHOLE, SPLIT, LIMIT, LIMIT_SPLIT] = PLAN_VARIANTS;

/** Three minutes that are not the trade's, then those given, then the last close goes on. */
function path(minutes: Ohlc[]) {
  const last = minutes.at(-1)![3];
  const all: Ohlc[] = [[1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1], ...minutes, ...Array.from({ length: PLAN_MIN }, (): Ohlc => [last, last, last, last])];
  const column = (k: number) => all.map((row) => row[k]);
  return { o: column(0), h: column(1), l: column(2), c: column(3) };
}
const mirror = (minutes: Ohlc[]): Ohlc[] => minutes.map(([o, h, l, c]) => [200 - o, 200 - l, 200 - h, 200 - c]);
const SHORT: PlanPrices = { side: "short", entry: 100, sl: 102, tp: [99, 98, 97], limit: 101 };

/** The trade of the long, checked against the same one upside down. */
function trade(minutes: Ohlc[], variant: PlanVariant, plan: Partial<PlanPrices> = {}) {
  const long = tradePlanned(path(minutes), 3, { ...LONG, ...plan }, variant, COST);
  if (Object.keys(plan).length === 0) {
    // the cost is a share of the price, so without it: a short's prices are others
    const [a, b] = [tradePlanned(path(minutes), 3, LONG, variant, 0), tradePlanned(path(mirror(minutes)), 3, SHORT, variant, 0)];
    expect(b && { ...b, entry: 200 - b.entry, exit: 200 - b.exit }).toEqual(a && { ...a, exit: expect.closeTo(a.exit, 9), grossR: expect.closeTo(a.grossR, 9) });
  }
  return long;
}

test("the variants of the report: market and limit, whole at TP1 and in parts", () => {
  expect(PLAN_VARIANTS).toEqual([
    { exit: "tp1", execution: "takerTaker" }, { exit: "split", execution: "takerTaker" },
    { exit: "tp1", execution: "makerEntry" }, { exit: "split", execution: "makerEntry" },
  ]);
});

test("whole at TP1: R in parts of the distance to the stop, the costs apart", () => {
  expect(trade([[100, 100.5, 99.5, 100], [100, 101, 100, 100.5]], WHOLE)).toEqual({ from: 3, to: 4, entry: 100, exit: 101, outcome: 1, grossR: 0.5, costR: 0.05 });
});

test("the stop: at its price, before a take of the same minute, and at the open of a minute that opens beyond it", () => {
  expect(trade([[100, 100.5, 98, 100]], WHOLE)).toMatchObject({ to: 3, exit: 98, outcome: -1, grossR: -1 });
  expect(trade([[100, 101, 98, 100]], WHOLE)).toMatchObject({ outcome: -1, grossR: -1 });
  expect(trade([[100, 100, 99, 99], [97, 97.5, 96, 97]], WHOLE)).toMatchObject({ to: 4, exit: 97, outcome: -1, grossR: -1.5 });
});

test("without TP1 it is closed after 6 candles of 5m, with it nothing of the time stop is left", () => {
  expect(trade([[100, 100.4, 99, 100.4]], WHOLE)).toMatchObject({ to: 3 + 29, exit: 100.4, outcome: 0, grossR: expect.closeTo(0.2, 9) });
  // TP1 in the last minute of the time still counts
  const late: Ohlc[] = [...Array.from({ length: 29 }, (): Ohlc => [100, 100, 100, 100]), [100, 101, 100, 100.6]];
  expect(trade(late, SPLIT)).toMatchObject({ outcome: 1 });
  expect(trade([[100, 100, 100, 100], ...late], SPLIT)).toMatchObject({ outcome: 0, to: 3 + 29 });
});

test("in parts: 50% at TP1, the rest with the stop at break-even, the last at TP3 or after 24 candles", () => {
  // all three takes, in minutes of their own: 0.5·0.5 + 0.3·1 + 0.2·1.5
  expect(trade([[100, 101, 100, 101], [101, 102, 101, 102], [102, 103, 102, 103]], SPLIT)).toMatchObject({ to: 5, outcome: 1, grossR: expect.closeTo(0.85, 9) });
  // all in one minute
  expect(trade([[100, 103, 100, 103]], SPLIT)).toMatchObject({ to: 3, grossR: expect.closeTo(0.85, 9) });
  // back to the entry with the costs, 100.1: a win of 0.5·0.5R and 0.05R of costs on the other half
  expect(trade([[100, 101, 100, 101], [101, 101, 100, 100.5]], SPLIT)).toMatchObject({ to: 4, outcome: 1, exit: expect.closeTo(100.55, 9) });
  // the time of the whole plan
  expect(trade([[100, 101, 100, 101], [101, 101, 100.8, 100.8]], SPLIT)).toMatchObject({ to: 3 + PLAN_MIN - 1, outcome: 1, exit: expect.closeTo(100.9, 9) });
});

test("the minute of TP1 that closes below the break-even has closed the rest there", () => {
  expect(trade([[100, 101, 100, 100.05]], SPLIT)).toMatchObject({ to: 3, outcome: 1, exit: expect.closeTo(0.5 * 101 + 0.5 * 100.1, 9) });
});

test("a TP1 nearer than the costs leaves the stop where it was until the price is past the break-even", () => {
  const near: Partial<PlanPrices> = { tp: [100.05, 102, 103] };
  expect(trade([[100, 100.06, 100, 100], [100, 100, 98, 98]], SPLIT, near)).toMatchObject({ to: 4, outcome: 1, exit: expect.closeTo(0.5 * 100.05 + 0.5 * 98, 9) });
});

test("the limit order: only where the card offers one, traded through within three minutes, a take of its minute only by the close", () => {
  expect(trade([[100, 101, 99, 100]], LIMIT)).toBeNull(); // touched, not gone through
  expect(trade([[100, 100, 98.9, 100]], LIMIT, { limit: null })).toBeNull();
  const wait = (n: number): Ohlc[] => [...Array.from({ length: n }, (): Ohlc => [100, 100, 100, 100]), [100, 101, 98.9, 100], [100, 101, 100, 101]];
  // 1 to the stop from 99: TP1 is 2R away
  expect(trade(wait(0), LIMIT)).toEqual({ from: 3, to: 4, entry: 99, exit: 101, outcome: 1, grossR: 2, costR: expect.closeTo(0.099, 9) });
  expect(trade(wait(2), LIMIT)).toMatchObject({ from: 5, to: 6 });
  expect(trade(wait(3), LIMIT)).toBeNull();
  // the fill and the stop in one minute
  expect(trade([[100, 100, 97, 97]], LIMIT_SPLIT)).toMatchObject({ from: 3, to: 3, exit: 98, outcome: -1, grossR: -1 });
});
