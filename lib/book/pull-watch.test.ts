import { expect, test } from "vitest";
import { PullWatch, type LevelPart } from "./pull-watch";
import type { Wall } from "./walls";

const wallOf = (over: Partial<Wall> = {}): Wall => ({
  side: "bid", from: 98, to: 99, price: 98.5, usdt: 100, z: 9, firstSeen: 0, ageSec: 60, confirmed: true, distPct: 1, distAtr: null, absorbSec: null, ...over,
});

/** A Wall of 100 USDT on Bybit, best bid 100; each step sets what is left of it and where the best bids are. */
function setup(wall = wallOf()) {
  const watch = new PullWatch();
  const book: Record<string, Omit<LevelPart, "exchange">> = { bybit: { usdt: 100, best: 100, known: true }, binance: { usdt: 0, best: 100, known: true } };
  const step = (now: number, over: { usdt?: number; best?: number; isWall?: boolean; binance?: Partial<LevelPart>; walls?: Wall[] } = {}) => {
    const { usdt, best, isWall = (usdt ?? book.bybit.usdt) >= 80, binance, walls } = over;
    if (usdt !== undefined) book.bybit.usdt = usdt;
    if (best !== undefined) book.bybit.best = best;
    Object.assign(book.binance, binance);
    return watch.update(walls ?? (isWall ? [wall] : []), {
      now, level: () => Object.entries(book).map(([exchange, part]) => ({ exchange, ...part })),
    });
  };
  return { watch, step };
}

test("70% gone at once and not back within 2 s: vanished, for 5 s", () => {
  const { step } = setup();
  step(0);
  step(200);
  expect(step(400, { usdt: 30 })).toEqual([]);
  expect(step(2399)).toEqual([]);
  expect(step(2400)).toEqual([{ side: "bid", from: 98, to: 99, price: 98.5, usdt: 100, leftUsdt: 30, wholeAt: 200, goneAt: 400 }]);
  expect(step(7400)).toHaveLength(1);
  expect(step(7401)).toEqual([]);
});

test("less than 70%, or 70% spread over more than 3 s, is not a pull", () => {
  const { step } = setup();
  step(0);
  step(200, { usdt: 31 });
  expect(step(5000)).toEqual([]);
  const slow = setup();
  slow.step(0);
  // still a Wall by the size rules while it melts
  [80, 60, 40, 24].forEach((usdt, i) => slow.step((i + 1) * 1500, { usdt, isWall: true }));
  expect(slow.step(9000, { isWall: false })).toEqual([]);
  // the same way down within 3 s is one
  const fast = setup();
  fast.step(0);
  [80, 60, 40, 24].forEach((usdt, i) => fast.step((i + 1) * 700, { usdt, isWall: true }));
  expect(fast.step(4800, { isWall: false })).toMatchObject([{ usdt: 100, wholeAt: 0, goneAt: 2800 }]);
});

test("a Wall re-quoted within 2 s is not gone", () => {
  const { step } = setup();
  step(0);
  step(200, { usdt: 0 });
  step(1500, { usdt: 100 });
  expect(step(5000)).toEqual([]);
});

test("price at the level may have filled it: the count starts over", () => {
  const eaten = setup();
  eaten.step(0);
  eaten.step(200, { best: 98.9 }); // the best bid is the Wall itself
  eaten.step(400, { usdt: 0, best: 97.9 });
  expect(eaten.step(3000)).toEqual([]);
  // eaten between two frames: gone, and the best bid is already below it
  const through = setup();
  through.step(0);
  through.step(200, { usdt: 0, best: 97.9 });
  expect(through.step(3000)).toEqual([]);
  // price that falls through only after the Wall was pulled does not excuse it
  const spoof = setup();
  spoof.step(0);
  spoof.step(200, { usdt: 0 });
  spoof.step(600, { best: 97 });
  expect(spoof.step(2200)).toHaveLength(1);
});

test("the other exchange quoting below the level does not matter unless it holds a part of the Wall", () => {
  const { step } = setup();
  step(0, { binance: { best: 97.5 } });
  step(200, { usdt: 0 });
  expect(step(2200)).toHaveLength(1);
  const both = setup();
  both.step(0, { binance: { best: 98.5, usdt: 5 } });
  both.step(200, { usdt: 0 });
  expect(both.step(2200)).toEqual([]);
});

test("asks: the best ask in the Wall's bin or above it is price at the level", () => {
  for (const [best, found] of [[100, 0], [99.9, 1]] as const) {
    const { step } = setup(wallOf({ side: "ask", from: 100, to: 101, price: 100.5 }));
    step(0, { best, binance: { best: 99.9 } });
    step(200, { usdt: 0 });
    expect(step(2200)).toHaveLength(found);
  }
});

test("a new Wall is not watched; another zoom, a new coverage and a reset start over", () => {
  const fresh = setup(wallOf({ confirmed: false }));
  fresh.step(0);
  fresh.step(200, { usdt: 0 });
  expect(fresh.step(2200)).toEqual([]);

  const zoomed = setup();
  zoomed.step(0);
  const [half] = [wallOf({ from: 98.5, to: 99, price: 98.75 })];
  zoomed.step(200, { usdt: 30, walls: [half] }); // the narrower bin holds less of it
  expect(zoomed.step(2400, { walls: [half] })).toEqual([]);

  const covered = setup();
  covered.step(0, { binance: { usdt: 80 } });
  covered.step(200, { usdt: 10, binance: { usdt: 0, known: false } });
  expect(covered.step(2400)).toEqual([]);

  const { watch, step } = setup();
  step(0);
  step(200, { usdt: 0 });
  watch.reset();
  expect(step(2400)).toEqual([]);
});
