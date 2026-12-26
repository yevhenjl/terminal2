import { describe, expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { impulsePullback, phaseText } from "./impulse-pullback";

const MIN = 60_000;
const T0 = 1_800_000_000_000;

/** 1m candles through these closes; `mirror`: the same market falling where it rose. */
function minutes(closes: number[], mirror = false, wicks: Record<number, Partial<Pick<Candle, "h" | "l">>> = {}): Candle[] {
  return closes.map((c, i) => {
    const o = closes[i - 1] ?? c;
    const { h = Math.max(o, c), l = Math.min(o, c) } = wicks[i] ?? {};
    const m = (p: number) => (mirror ? 200 - p : p);
    return { t: T0 + i * MIN, o: m(o), h: mirror ? m(l) : h, l: mirror ? m(h) : l, c: m(c), v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed: true };
  });
}
const flat = (n: number, price = 100) => Array.from({ length: n }, () => price);
/** 100 for 70 minutes, a dip to 99, then +10% in four minutes: 101, 104, 107, 110. */
const pump = [...flat(70), 99, 101, 104, 107, 110];
const DIP = 70;

describe.each([false, true])("mirrored: %s", (mirror) => {
  const p = (price: number) => (mirror ? 200 - price : price);
  const find = (closes: number[], wicks = {}) => impulsePullback(minutes(closes, mirror, wicks), "move", "0.01");

  test("from the extreme of the hour before the Impulse to the farthest price; levels of the way back", () => {
    const leg = find(pump)!;
    expect(leg).toMatchObject({ up: !mirror, a: { t: T0 + DIP * MIN, price: p(99) }, b: { t: T0 + 74 * MIN, price: p(110) } });
    expect(leg.levels.map((l) => l.k)).toEqual([0.382, 0.5, 0.618]);
    expect(leg.levels.map((l) => l.price)).toEqual([105.8, 104.5, 103.2].map((x) => expect.closeTo(p(x), 6)));
  });

  test("the caption: the size of the move, what the price has given back, the minutes since its end", () => {
    const [sign, end] = mirror ? ["−", "дна"] : ["+", "вершины"];
    // 99 → 110 is +11.1%; mirrored 101 → 90 is −10.9%
    const size = mirror ? "10.9" : "11.1";
    expect(phaseText(find(pump)!)).toBe(`рывок ${sign}${size}% · откат 0% · 0 мин от ${end}`);
    expect(phaseText(find([...pump, 108, 106, 105.5])!)).toBe(`рывок ${sign}${size}% · откат 41% · 3 мин от ${end}`);
    // the minutes go on while the price stands
    expect(phaseText(find([...pump, 105.5, 105.5, 105.5, 105.5])!)).toContain(`4 мин от ${end}`);
  });

  test("no Impulse, no grid: 4% in five minutes, or 10% in an hour", () => {
    expect(find([...flat(70), 101, 102, 103, 104])).toBeNull();
    expect(find([...flat(70), ...Array.from({ length: 60 }, (_, i) => 100 + i / 6)])).toBeNull();
    expect(impulsePullback([], "move", "0.01")).toBeNull();
  });

  test("the end follows the price and stays through a pullback, a bounce and a move back that is an Impulse itself", () => {
    expect(find([...pump, 112, 115])!.b.price).toBeCloseTo(p(115));
    const back = [...pump, 108, 105, 103, 102]; // −7% in four minutes
    const leg = find(back)!;
    expect([leg.a.price, leg.b.price]).toEqual([p(99), p(110)]);
    expect(find([...back, 104, 107, 106])).toEqual({ ...leg, now: expect.anything() });
  });

  test("it is over when the price is back at the beginning, by a wick too", () => {
    const low = [...pump, 106, 102];
    expect(find([...low, 100], { 77: { l: 99.1 } })).not.toBeNull();
    // the way down was an Impulse of its own: from here on that one is shown
    expect(find([...low, 100], { 77: { l: 99 } })?.up).toBe(mirror);
  });

  test("four hours after the Signal it is over", () => {
    // the Signal is in minute 73 (104 / 99 = +5.05% in 72): 240 minutes from there
    const last = (extra: number) => find([...pump, ...flat(extra, 108)]);
    expect(last(236)).not.toBeNull();
    expect(last(240)).toBeNull();
  });

  test("a later Impulse the same way takes over when the first is over", () => {
    const second = [...pump, ...flat(200, 108), 112, 116, 120];
    expect(find(second)!.a.price).toBeCloseTo(p(99));
    const later = find([...second, ...flat(40, 118)])!;
    expect([later.a.price, later.b.price]).toEqual([p(108), p(120)]);
  });
});

test("a depth that rounds to nothing is 0, not -0", () => {
  const grid = impulsePullback(minutes(pump), "move", "0.01")!;
  expect(phaseText({ ...grid, now: { t: grid.now.t, price: 110.01 } })).toContain("откат 0%");
});

test("the kind of Impulse is the trader's: a range of 5% whose price has come back is one for «Волатильность» only", () => {
  // 97.7 → 102.6 is 5.0% of range; from either extreme the price moves less than 5% before it turns
  const candles = minutes([...flat(70), 102.6, 98, 100], false, { 71: { l: 97.6 } });
  expect(impulsePullback(candles, "move", "0.01")).toBeNull();
  expect(impulsePullback(candles, "volatility", "0.01")).toMatchObject({ up: false, a: { price: 102.6 }, b: { price: 97.6 } });
});
