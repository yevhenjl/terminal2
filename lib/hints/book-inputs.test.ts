import { describe, expect, test } from "vitest";
import type { BookFrame } from "@/lib/book/order-book";
import { BookFeed, withoutTrades } from "./book-feed";
import { SpreadWatch } from "./spread-watch";

describe("BookFeed", () => {
  const frame = (value: number | null, over: Partial<BookFrame> = {}): BookFrame => ({
    symbol: "BTCUSDT", status: "live", source: "sum", exchanges: [], step: 1, bins: [], maxUsdt: 0, coverage: [], rpi: false, ts: 0, mid: 1000,
    walls: [], pulled: [], vanished: [], imbalance: [{ pct: 0.5, value, partial: false }, { pct: 1, value: 0.9, partial: false }], ...over,
  });
  /** Feeds a value a second, from second 0; how long the last one has held at the end, ms. */
  const held = (frames: (BookFrame | null)[]) => {
    const feed = new BookFeed();
    frames.forEach((f, i) => feed.update(f, i * 1000));
    return feed.read("BTCUSDT", (frames.length - 1) * 1000)?.imbalance?.heldMs;
  };

  test("the ±0.5% imbalance holds while it stays at 0.4 or more on one side", () => {
    expect(held([0.4, 0.9, 0.5].map((v) => frame(v)))).toBe(2000);
    expect(held([0.5, 0.39, 0.5, 0.5].map((v) => frame(v)))).toBe(1000);
    expect(held([0.5, 0.5, -0.5].map((v) => frame(v)))).toBe(0);
    expect(held([0.5, 0.5, 0.1].map((v) => frame(v)))).toBe(0);
  });

  test("a resync, another source or symbol, and a gap start it over", () => {
    expect(held([frame(0.5), frame(0.5, { status: "resyncing" }), frame(0.5), frame(0.5)])).toBe(1000);
    expect(held([frame(0.5, { source: "bybit" }), frame(0.5)])).toBe(0);
    expect(held([frame(0.5, { symbol: "ETHUSDT" }), frame(0.5)])).toBe(0);
    const feed = new BookFeed();
    feed.update(frame(0.5), 0);
    feed.update(frame(0.5), 2001);
    expect(feed.read("BTCUSDT", 2001)!.imbalance).toEqual({ value: 0.5, heldMs: 0 });
  });

  test("a band past the books' coverage is unknown", () => {
    expect(held([frame(0.5, { imbalance: [{ pct: 0.5, value: 0.5, partial: true }] })])).toBeUndefined();
  });

  test("only a live, recent frame of the symbol is read, and only confirmed Walls", () => {
    const feed = new BookFeed();
    const wall = { side: "bid" as const, from: 1, to: 2, price: 1.5, usdt: 1, z: 9, firstSeen: 0, ageSec: 0, distPct: 1, distAtr: null, absorbSec: null, pulls: 0 };
    feed.update(frame(0, { walls: [{ ...wall, confirmed: false }, { ...wall, confirmed: true }] }), 0);
    expect(feed.read("BTCUSDT", 2000)!.walls).toHaveLength(1);
    expect(feed.read("BTCUSDT", 2001)).toBeNull();
    expect(feed.read("ETHUSDT", 0)).toBeNull();
    feed.update(frame(0, { status: "resyncing" }), 100);
    expect(feed.read("BTCUSDT", 100)).toBeNull();
    feed.update(null, 200);
    expect(feed.read("BTCUSDT", 200)).toBeNull();
  });
});

test("repeated: a Wall near the price, new or confirmed, that stood 5 s where Walls were pulled 3 times", () => {
  const wall = { side: "bid" as const, from: 1, to: 2, price: 1.5, usdt: 1, z: 9, firstSeen: 0, ageSec: 5, confirmed: false, distPct: 0.5, distAtr: null, absorbSec: null, pulls: 3 };
  const repeated = (over: Partial<typeof wall>) => {
    const feed = new BookFeed();
    feed.update({
      symbol: "BTCUSDT", status: "live", source: "sum", exchanges: [], step: 1, bins: [], maxUsdt: 0, coverage: [], rpi: false, ts: 0, mid: 1000,
      walls: [{ ...wall, ...over }], pulled: [], vanished: [], imbalance: [],
    }, 0);
    return feed.read("BTCUSDT", 0)!.repeated.length;
  };
  expect([{}, { confirmed: true, ageSec: 60 }, { pulls: 2 }, { ageSec: 4.9 }, { distPct: 0.51 }].map(repeated)).toEqual([1, 1, 0, 0, 0]);
});

test("withoutTrades: from half a second before the Wall was last whole until it was gone, in its bin and on its side", () => {
  const wall = { side: "ask" as const, from: 5, to: 6, price: 5.5, usdt: 9, leftUsdt: 0, wholeAt: 10_000, goneAt: 10_200 };
  const asked: unknown[] = [];
  const filled = (sum: number) => (...args: unknown[]) => { asked.push(args); return sum; };
  expect(withoutTrades([wall], filled(0))).toEqual([wall]);
  expect(withoutTrades([wall], filled(1))).toEqual([]);
  expect(asked[0]).toEqual(["ask", 5, 6, 9500, 10_200]);
});

describe("SpreadWatch", () => {
  /** A quote around 10 000, where a spread of 1 bp is 1 USDT: 10 ticks of 0.1. */
  const quote = (watch: SpreadWatch, symbol: string, bps: number) => watch.tick(symbol, 10_000 - bps / 2, 10_000 + bps / 2);
  const read = (watch: SpreadWatch, symbol: string, now: number) => watch.read(symbol, now, 0.1);
  /** A minute-long history is not enough, five minutes are. */
  const warm = (watch: SpreadWatch, symbol = "X", from = 0) => {
    quote(watch, symbol, 1);
    let last = null;
    for (let i = -1; i < 300; i++) last = read(watch, symbol, from + i * 1000);
    return last;
  };

  test("silent until 5 minutes of samples; then the last second against the median", () => {
    const watch = new SpreadWatch();
    quote(watch, "X", 1);
    expect(read(watch, "X", -1000)).toBeNull(); // the second the first quote came in is not a whole one
    for (let i = 0; i < 299; i++) expect(read(watch, "X", i * 1000)).toBeNull();
    expect(read(watch, "X", 299_000)).toEqual({ bps: 1, medianBps: 1, ticks: 10, wideSec: 0 });
  });

  test("a second counts with its narrowest spread: a flicker is not a wide spread", () => {
    const watch = new SpreadWatch();
    warm(watch);
    quote(watch, "X", 9);
    quote(watch, "X", 1);
    expect(read(watch, "X", 300_000)!.bps).toBe(1);
    quote(watch, "X", 9);
    expect(read(watch, "X", 301_000)!.bps).toBe(1);
    expect(read(watch, "X", 301_100)!.bps).toBe(1); // an evaluation in between is not another second
    expect(read(watch, "X", 302_000)!.bps).toBe(9);
  });

  test("a lost stream says nothing until it quotes again; the history of a symbol survives a look at another one", () => {
    const watch = new SpreadWatch();
    warm(watch);
    watch.lost();
    expect(read(watch, "X", 300_000)).toBeNull();
    quote(watch, "Y", 5);
    expect(read(watch, "X", 301_000)).toBeNull();
    expect(read(watch, "Y", 301_000)).toBeNull();
    quote(watch, "X", 9);
    expect(read(watch, "X", 302_000)).toBeNull(); // one quote is not a second of it
    quote(watch, "X", 2);
    expect(read(watch, "X", 303_000)).toEqual({ bps: 2, medianBps: 1, ticks: 20, wideSec: 0 });
    watch.prune(302_000 + 3_600_000);
    quote(watch, "X", 2);
    expect(read(watch, "X", 302_000 + 3_600_000)).toBeNull();
  });

  test("the typical spread for the calculator: the median of the hour, else the quote of now", () => {
    const watch = new SpreadWatch();
    expect(watch.typical("X", 0)).toBeNull();
    quote(watch, "X", 4);
    expect(watch.typical("X", 0)).toBeCloseTo(4, 9);
    expect(watch.typical("Y", 0)).toBeNull();
    warm(watch);
    quote(watch, "X", 9);
    expect(watch.typical("X", 300_000)).toBe(1);
  });

  describe("wideSec", () => {
    /** Five minutes at 1 bp, then a wide quote; `second` closes the next second, with a new quote or without. */
    const widened = () => {
      const watch = new SpreadWatch();
      warm(watch);
      quote(watch, "X", 4);
      let now = 300_000;
      const second = (bps?: number, tickSize: number | null = 0.1) => {
        if (bps !== undefined) quote(watch, "X", bps);
        return watch.read("X", (now += 1000), tickSize)!.wideSec;
      };
      const silent = (seconds: number) => Array.from({ length: seconds }, () => second()).at(-1);
      expect(read(watch, "X", now)!.wideSec).toBe(0); // it still began with the narrow quote
      return { watch, second, silent, now: () => now };
    };

    test("counts the seconds in a row the spread is wide, a narrow one starts over", () => {
      const { watch, second, now } = widened();
      expect([second(4), second(4), second(4)]).toEqual([1, 2, 3]);
      quote(watch, "X", 4);
      expect(read(watch, "X", now() + 100)!.wideSec).toBe(3); // an evaluation in between is not another second
      expect([second(4), second(1), second(4), second(4)]).toEqual([4, 0, 0, 1]);
      watch.lost();
      quote(watch, "X", 4);
      expect(read(watch, "X", now() + 1000)).toBeNull();
      quote(watch, "X", 4);
      expect(read(watch, "X", now() + 2000)!.wideSec).toBe(1);
    });

    test("silent seconds count once a wide quote follows: a thin coin quotes seldom", () => {
      const { watch, second, silent } = widened();
      expect(second(4)).toBe(1);
      expect(silent(9)).toBe(1);
      expect(second(4)).toBe(11);
      expect(silent(3)).toBe(11);
      expect(second(1)).toBe(0);
      // the same when the run begins with them
      quote(watch, "X", 4);
      expect([second(), second(), second(4)]).toEqual([0, 0, 2]);
    });

    test("a longer silence may be a stream that hangs: the count starts over", () => {
      const { second, silent } = widened();
      for (let i = 0; i < 6; i++) second(4);
      expect(silent(10)).toBe(6);
      expect(silent(1)).toBe(0);
      expect(second(4)).toBe(1);
    });

    test("three medians of a coin with a coarse tick are few ticks: not wide; nor is anything without a tickSize", () => {
      const { second } = widened();
      expect([second(4, 1), second(4, 1)]).toEqual([0, 0]);
      expect([second(4, null), second(4, null)]).toEqual([0, 0]);
      expect(second(4, 0.8)).toBe(1); // 5 ticks
    });
  });
});
