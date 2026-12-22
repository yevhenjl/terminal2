import { expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { atr5, findMove, M5_MS } from "./leg";
import { candlesAt, MIN, PUMP_AT } from "./testing/pump-fade";

const at = (now: number, shape = {}) => {
  const { closed, forming } = candlesAt(now, 5, 60, shape);
  return { candles: forming ? [...closed, forming] : closed, atr: atr5(closed)! };
};
const move = (minute: number, impulse: Parameters<typeof findMove>[2] = null, shape = {}) => {
  const now = PUMP_AT + minute * MIN;
  const { candles, atr } = at(now, shape);
  return findMove(candles, atr, impulse, now);
};

test("the running leg counts as soon as it is 3·ATR₅ long, before a pullback confirms it", () => {
  expect(move(0)).toBeNull(); // the calm goes 0.7 there and back, ATR₅ is 0.3
  expect(move(5.5)).toMatchObject({ up: true, a: { t: PUMP_AT, price: 99.9 }, b: { t: PUMP_AT + M5_MS } });
  expect(move(15)).toMatchObject({ up: true, a: { t: PUMP_AT, price: 99.9 }, b: { t: PUMP_AT + 2 * M5_MS, price: 106 } });
  // the leg before it in the same direction: the last wave of the calm
  expect(move(15)!.prev).toMatchObject({ from: { price: 99.95 }, to: { price: 100.65 } });
});

test("a drop is the same, mirrored", () => {
  expect(move(15, null, { down: true })).toMatchObject({ up: false, a: { t: PUMP_AT, price: 100.1 }, b: { t: PUMP_AT + 2 * M5_MS, price: 94 } });
});

test("a leg counts until its B is 30 minutes old", () => {
  // both legs are strong by then, the fade is the newer one
  expect(move(30)).toMatchObject({ up: false, a: { price: 106 } });
});

/** 5m candles from closes; each opens at the last close, with 0.1 of wick. */
function series(closes: readonly number[]): Candle[] {
  return closes.map((c, i) => {
    const o = closes[i - 1] ?? c;
    return { t: i * M5_MS, o, h: Math.max(o, c) + 0.1, l: Math.min(o, c) - 0.1, c, v: 1, qv: 100, takerBuyQv: 50, trades: 1, closed: true };
  });
}
const wave = Array.from({ length: 30 }, (_, i) => 100 + (i % 6 < 3 ? i % 6 : 6 - (i % 6)) * 0.3);

test("a leg of more than 12 candles is a trend, not a strong move; an Impulse on its way is one", () => {
  const slow = series([...wave, ...Array.from({ length: 14 }, (_, i) => 100 + (i + 1) * 0.5)]);
  const now = slow.at(-1)!.t + M5_MS;
  expect(findMove(slow, atr5(slow)!, null, now)).toBeNull();
  const byImpulse = findMove(slow, atr5(slow)!, { side: "long", since: now - 1000 }, now)!;
  // B: the extreme since the Impulse's window; A: the lowest Low of the 12 candles before it
  expect(byImpulse).toMatchObject({ up: true, b: { t: slow.at(-1)!.t, price: 107.1 }, a: { t: slow.at(-13)!.t } });
  expect(byImpulse.a.price).toBeCloseTo(slow.at(-13)!.l, 9);
});

test("a new high after a confirmed pullback goes on with the move from its A", () => {
  const replace = { 26: [104.65, 106.5, 104.6, 106.45, 60, 0.7] as [number, number, number, number, number, number] };
  expect(move(27, null, { replace })).toMatchObject({ up: true, a: { t: PUMP_AT, price: 99.9 }, b: { price: 106.5 } });
});

test("no ATR without 14 closed candles", () => {
  expect(atr5(series(wave).slice(0, 13))).toBeNull();
  expect(atr5(series(wave).slice(0, 14))).toBeGreaterThan(0);
});
