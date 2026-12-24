import { expect, test } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { PullWatch, type LevelPart } from "./pull-watch";
import type { Wall } from "./walls";

const REPEAT = DEFAULTS.book.wall.repeat;

const wallOf = (over: Partial<Wall> = {}): Wall => ({
  side: "bid", from: 98, to: 99, price: 98.5, usdt: 100, z: 9, firstSeen: 0, ageSec: 60, confirmed: true, distPct: 0.5, distAtr: null, absorbSec: null, pulls: 0, ...over,
});

interface Part { usdt: number; best: number | null; known: boolean }

/**
 * A Wall of 100 USDT on Bybit in the bin 98–99 (step 1), best bid 100; each step sets what is left of it and where the
 * best bids are. `bins`: USDT of other bins.
 */
function setup(wall = wallOf()) {
  const watch = new PullWatch();
  const book: Record<string, Part> = { bybit: { usdt: 100, best: 100, known: true }, binance: { usdt: 0, best: 100, known: true } };
  const others = new Map<number, number>();
  let size = 1;
  let clock = 0;
  const step = (now: number, over: Parameters<typeof once>[1] = {}) => {
    // the frames in between, with the book as the last step left it
    for (clock += 200; clock < now; clock += 200) once(clock, { isWall: lastIsWall });
    clock = now;
    return once(now, over);
  };
  let lastIsWall = false;
  const once = (now: number, over: {
    usdt?: number; best?: number | null; isWall?: boolean; binance?: Partial<Part>; walls?: Wall[]; bins?: Record<number, number>; step?: number;
  } = {}) => {
    const { usdt, best, isWall = (usdt ?? book.bybit.usdt) >= 80, binance, walls, bins } = over;
    lastIsWall = isWall;
    if (usdt !== undefined) book.bybit.usdt = usdt;
    if (best !== undefined) book.bybit.best = best;
    size = over.step ?? size;
    Object.assign(book.binance, binance);
    for (const [bin, sum] of Object.entries(bins ?? {})) others.set(Number(bin), sum);
    return watch.update(walls ?? (isWall ? [wall] : []), {
      now, step: size,
      usdt: (_side, bin) => (bin === Math.floor(wall.price / size) ? book.bybit.usdt + book.binance.usdt : (others.get(bin) ?? 0)),
      parts: () => (): LevelPart[] => Object.entries(book).map(([exchange, p]) => (
        { exchange, holds: p.usdt > 0, bestBin: p.best === null ? null : Math.floor(p.best / size), known: p.known })),
    });
  };
  return { watch, step, once };
}

test("70% gone at once and not back within 2 s: vanished, for 5 s", () => {
  const { step } = setup();
  step(0);
  step(200);
  expect(step(400, { usdt: 30 })).toEqual([]);
  expect(step(2399)).toEqual([]);
  expect(step(2400)).toEqual([{ side: "bid", from: 98, to: 99, price: 98.5, usdt: 100, leftUsdt: 30, wholeAt: 200, goneAt: 400, confirmed: true }]);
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
  expect(fast.step(4800, { isWall: false })).toMatchObject([{ usdt: 100, wholeAt: 600, goneAt: 2800 }]);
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

test("a new Wall is watched once it has stood `minAgeSec`, and reported as not confirmed", () => {
  for (const [ageSec, found] of [[REPEAT.minAgeSec - 0.1, []], [REPEAT.minAgeSec, [{ confirmed: false }]]] as const) {
    const { step } = setup(wallOf({ confirmed: false, ageSec }));
    step(0);
    step(200, { usdt: 0 });
    expect(step(2200)).toMatchObject(found);
  }
  // confirmed only after most of it had gone: what was pulled had not held its 30 s
  const late = setup(wallOf({ confirmed: false }));
  late.step(0);
  late.step(200, { usdt: 30, walls: [wallOf()] });
  expect(late.step(2200)).toMatchObject([{ confirmed: false }]);
});

test("another zoom, a new coverage and a reset start over", () => {

  const zoomed = setup();
  zoomed.step(0);
  zoomed.step(200, { usdt: 30, step: 0.5 }); // the narrower bin holds less of it
  expect(zoomed.step(2400)).toEqual([]);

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

test("only Walls within 0.5% of the price are watched", () => {
  const { step } = setup(wallOf({ distPct: 0.51 }));
  step(0);
  step(200, { usdt: 0 });
  expect(step(2200)).toEqual([]);
});

test("an order that turned up in a bin nearby was moved, not pulled", () => {
  for (const [sum, found] of [[75, 0], [60, 1]] as const) { // 5 stood there before: 70 of 100 are new, or 55
    const { step } = setup();
    step(0, { bins: { 97: 5 } });
    step(200, { usdt: 0, bins: { 97: sum } });
    expect(step(2200)).toHaveLength(found);
  }
  const far = setup();
  far.step(0);
  far.step(200, { usdt: 0, bins: { 96: 100 } });
  expect(far.step(2200)).toHaveLength(1);
});

test("frames more than a second apart prove nothing: the watch starts over", () => {
  for (const [gap, found] of [[1000, 1], [1001, 0]] as const) {
    const { once } = setup();
    once(0);
    once(gap, { usdt: 0 });
    once(gap + 1000);
    expect(once(gap + 2000)).toHaveLength(found);
  }
});

test("a report outlives a small step back of the books' clock; an emptied side is price at the level", () => {
  const { once, step } = setup();
  step(0);
  step(200, { usdt: 0 });
  expect(step(2200)).toHaveLength(1);
  expect(once(2150)).toHaveLength(1);
  expect(once(2400)).toHaveLength(1);
  const emptied = setup();
  emptied.step(0);
  emptied.step(200, { usdt: 0, best: null });
  expect(emptied.step(2200)).toEqual([]);
});
