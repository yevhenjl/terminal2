import { describe, expect, it } from "vitest";
import { BinanceBook } from "./binance-book";
import type { BinanceBookEngine } from "./binance-engine";
import type { BookStatus, BybitBookEngine } from "./book-engine";
import type { BookSides } from "./bins";
import {
  brightness, candleAverages, HeatmapBuffer, HeatmapRecorder, heatColor, heatmapStep, quantile, sampleColumn,
} from "./heatmap";
import { OrderBook } from "./order-book";

const sides = (bids: [number, number][], asks: [number, number][]): BookSides => ({ bids: new Map(bids), asks: new Map(asks) });
const noCoverage = { bid: null, ask: null };

describe("heatmapStep (PRD §6: 0.05% of the price at open, in ticks)", () => {
  it("rounds 0.05% of the price to whole ticks", () => {
    expect(heatmapStep(47_150, "0.1")).toBe(23.6); // 23.575 → 236 ticks
    expect(heatmapStep(2.345, "0.0001")).toBe(0.0012); // 0.00117 → 12 ticks
  });

  it("is at least one tick", () => {
    expect(heatmapStep(0.001234, "0.0001")).toBe(0.0001);
  });
});

describe("HeatmapBuffer: the 60-min ring", () => {
  it("holds 3600 columns × 120 bins in one Float32Array of ≈ 1.7 MB", () => {
    const buffer = new HeatmapBuffer();
    expect(buffer.values).toBeInstanceOf(Float32Array);
    expect(buffer.values.length).toBe(3600 * 120);
    expect(buffer.values.byteLength).toBe(1_728_000);
    // with the per-column time and base: still ≈ 1.7 MB
    expect(buffer.byteLength()).toBeLessThan(1_800_000);
  });

  it("drops the oldest column once full and keeps the order", () => {
    const buffer = new HeatmapBuffer(3, 2);
    for (let i = 0; i < 5; i++) buffer.push(i * 1000, i, [i, -i]);
    const seen: [number, number, number][] = [];
    buffer.forEach((t, base, offset) => seen.push([t, base, buffer.values[offset]]));
    expect(seen).toEqual([[2000, 2, 2], [3000, 3, 3], [4000, 4, 4]]);
    expect(buffer.count()).toBe(3);
    expect(buffer.firstTime()).toBe(2000);
  });

  it("refuses a column of another height", () => {
    expect(() => new HeatmapBuffer(2, 3).push(0, 0, [1, 2])).toThrow();
  });
});

describe("sampleColumn: one second of the book", () => {
  it("sums each side into bins centred on mid, bids + and asks −", () => {
    // step 1, 10 bins: mid 100.5 is in bin 100, so the column covers bins 95…104
    const book = sides([[100.2, 2], [100.4, 1], [97.5, 4]], [[101.1, 1], [103.9, 2]]);
    const { base, row } = sampleColumn([{ sides: book, priceDiv: 1 }], 100.5, 1, noCoverage, 10);
    expect(base).toBe(95);
    expect(row[100 - 95]).toBeCloseTo(100.2 * 2 + 100.4);
    expect(row[97 - 95]).toBeCloseTo(97.5 * 4);
    expect(row[101 - 95]).toBeCloseTo(-101.1);
    expect(row[103 - 95]).toBeCloseTo(-103.9 * 2);
    expect(row[99 - 95]).toBe(0);
  });

  it("keeps the larger side of a bin that holds both", () => {
    const book = sides([[100.1, 1]], [[100.9, 3]]);
    const { row, base } = sampleColumn([{ sides: book, priceDiv: 1 }], 100.5, 1, noCoverage, 10);
    expect(row[100 - base]).toBeCloseTo(-100.9 * 3);
  });

  it("marks the bins past the books' coverage unknown (NaN), not empty", () => {
    const book = sides([[99.5, 1]], [[101.5, 1]]);
    const { row, base } = sampleColumn([{ sides: book, priceDiv: 1 }], 100.5, 1, { bid: 98, ask: 102 }, 10);
    expect(row[97 - base]).toBeNaN();
    expect(row[98 - base]).toBe(0); // [98, 99) starts at the edge: known
    expect(row[102 - base]).toBe(0);
    expect(row[103 - base]).toBeNaN();
  });

  it("puts another exchange's prices on the chart's scale (Bybit SHIB vs Binance 1000SHIB)", () => {
    const book = sides([[0.0100, 1_000_000]], [[0.0102, 1_000_000]]);
    const { row, base } = sampleColumn([{ sides: book, priceDiv: 0.001 }], 10.1, 0.1, noCoverage, 10);
    expect(row[100 - base]).toBeCloseTo(10_000);
    expect(row[102 - base]).toBeCloseTo(-10_200);
  });
});

describe("candleAverages (PRD §6: each candle shows the per-bin average over its time)", () => {
  it("averages each bin over the candle's seconds, bids and asks apart, one candle per timeframe bucket", () => {
    const buffer = new HeatmapBuffer(10, 4);
    // candle 0 (0…5 s): three columns; candle 5000: two
    buffer.push(0, 10, [100, 0, -50, -10]);
    buffer.push(1000, 10, [200, 0, -50, -20]);
    buffer.push(2000, 10, [300, 30, -50, -30]);
    buffer.push(5000, 10, [10, 0, 0, -1]);
    buffer.push(9999, 10, [30, 0, 0, -3]);
    const candles = candleAverages(buffer, 5000);
    expect(candles.map((c) => [c.t, c.samples, c.base])).toEqual([[0, 3, 10], [5000, 2, 10]]);
    expect([...candles[0].bid]).toEqual([200, 10, 0, 0]);
    expect([...candles[0].ask]).toEqual([0, 0, 50, 20]);
    expect([...candles[1].bid]).toEqual([20, 0, 0, 0]);
    expect([...candles[1].ask]).toEqual([0, 0, 0, 2]);
  });

  it("follows the mid: columns with other bases are laid on one price grid", () => {
    const buffer = new HeatmapBuffer(10, 3);
    buffer.push(0, 100, [6, 0, -3]); // bins 100…102
    buffer.push(1000, 101, [6, 0, -9]); // bins 101…103
    const [candle] = candleAverages(buffer, 60_000);
    expect(candle.base).toBe(100);
    expect(candle.bid.length).toBe(4);
    // bin 100: only the first column knew it; bin 101: both (0 and 6); bin 103: only the second
    expect(candle.bid[0]).toBe(6);
    expect(candle.bid[1]).toBe(3);
    expect(candle.ask[2]).toBe(1.5);
    expect(candle.ask[3]).toBe(9);
  });

  it("leaves out the seconds a bin was unknown, and says unknown where it never was known", () => {
    const buffer = new HeatmapBuffer(10, 2);
    buffer.push(0, 0, [NaN, 10]);
    buffer.push(1000, 0, [8, 20]);
    buffer.push(2000, 0, [NaN, NaN]);
    const [candle] = candleAverages(buffer, 60_000);
    expect(candle.bid[0]).toBe(8);
    expect(candle.bid[1]).toBe(15);

    const unknown = new HeatmapBuffer(10, 1);
    unknown.push(0, 0, [NaN]);
    expect(candleAverages(unknown, 60_000)[0].bid[0]).toBeNaN();
  });

  it("buckets by the exchange clock: the offset moves a column across a candle boundary", () => {
    const buffer = new HeatmapBuffer(10, 1);
    buffer.push(299_500, 0, [1]);
    expect(candleAverages(buffer, 300_000, 0)[0].t).toBe(0);
    expect(candleAverages(buffer, 300_000, 1000)[0].t).toBe(300_000);
  });

  it("averages a full 5m candle of 300 seconds", () => {
    const buffer = new HeatmapBuffer(3600, 1);
    for (let s = 0; s < 300; s++) buffer.push(s * 1000, 0, [s < 150 ? 1000 : 3000]);
    const [candle] = candleAverages(buffer, 300_000);
    expect(candle.samples).toBe(300);
    expect(candle.bid[0]).toBe(2000);
  });
});

describe("colour (PRD §6 «Цвет»)", () => {
  it("normalises the log of the sum to the 99th percentile; at or past it the bin is full", () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    const p99 = quantile(values, 0.99);
    const median = quantile(values, 0.5);
    expect(p99).toBe(99);
    expect(median).toBe(50);
    expect(brightness(99, p99, median)).toBe(1);
    expect(brightness(1e9, p99, median)).toBe(1);
    expect(brightness(0, p99, median)).toBe(0);
    // the median is the log's unit: ln 2 / ln(1 + p99 / median)
    expect(brightness(median, p99, median)).toBeCloseTo(Math.LN2 / Math.log1p(99 / 50));
    // a skewed book: a typical bin stays dim next to the top 1%
    expect(brightness(1000, 200_000, 1000)).toBeLessThan(0.15);
    // monotonic
    expect(brightness(10, p99, median)).toBeLessThan(brightness(20, p99, median));
  });

  it("is blue → green for bids, yellow → red for asks, never more than 60% opaque", () => {
    expect(heatColor("bid", 0)).toBe("rgba(41,98,255,0)");
    expect(heatColor("bid", 1)).toBe("rgba(0,230,118,0.6)");
    expect(heatColor("ask", 0)).toBe("rgba(255,235,59,0)");
    expect(heatColor("ask", 1)).toBe("rgba(255,23,68,0.6)");
    expect(heatColor("ask", 7)).toBe("rgba(255,23,68,0.6)");
  });
});

describe("HeatmapRecorder", () => {
  it("fixes Δ_hm at the first column and keeps it while the price moves", () => {
    const rec = new HeatmapRecorder(10, 10);
    const input = (mid: number) => [{ sides: sides([[mid - 0.01, 1]], [[mid + 0.01, 1]]), priceDiv: 1 }];
    rec.sample(0, input(100), 100, noCoverage, "0.01");
    rec.sample(1000, input(120), 120, noCoverage, "0.01");
    expect(rec.step()).toBe(0.05);
    const frame = rec.frame("X", 60_000, 0);
    expect(frame.step).toBe(0.05);
    expect(frame.columns).toBe(2);
    expect(frame.since).toBe(0);
    expect(frame.candles).toHaveLength(1);
  });

  it("skips a second without a mid and keeps only the candles from `fromT` on", () => {
    const rec = new HeatmapRecorder(10, 4);
    rec.sample(0, [], null, noCoverage, "1");
    expect(rec.frame("X", 1000, 0).since).toBeNull();
    const input = [{ sides: sides([[99, 1]], [[101, 1]]), priceDiv: 1 }];
    rec.sample(0, input, 100, noCoverage, "1");
    rec.sample(5000, input, 100, noCoverage, "1");
    expect(rec.frame("X", 1000, 0, 3000).candles.map((c) => c.t)).toEqual([5000]);
  });
});

/** Engines handing out one Binance book (the source `binance`) whose status the test sets. */
function binanceOnly(book: BinanceBook) {
  const state = { binance: "live" as BookStatus, bybit: "absent" as BookStatus };
  const bybit = {
    status: () => state.bybit, liveBook: () => null, open: () => {}, close: () => {}, rebuild: () => {},
  } as unknown as BybitBookEngine;
  const binance = {
    status: () => state.binance, book: () => (state.binance === "live" ? book : null), setRpi: () => {},
    open: () => {}, close: () => {}, rebuild: () => {},
  } as unknown as BinanceBookEngine;
  return { state, book: new OrderBook(bybit, binance) };
}

describe("OrderBook heatmap", () => {
  const liveBook = () => {
    const book = new BinanceBook();
    book.onEvent({ U: 1, u: 2, pu: 0, ts: 1, b: [], a: [] });
    book.onSnapshot({ lastUpdateId: 1, ts: 1, bids: [["99.9", "10"], ["98", "5"]], asks: [["100.1", "10"]] });
    return book;
  };
  const request = { tfMs: 300_000, offsetMs: 0, fromT: -Infinity, tickSize: "0.01" };

  it("takes a column a second once the tickSize is known, from the same books as the strip", () => {
    const { book } = binanceOnly(liveBook());
    book.open("BTCUSDT", { source: "binance", rpi: false });
    book.sampleHeatmap(0);
    expect(book.heatmap(request).columns).toBe(0); // no tickSize yet
    book.sampleHeatmap(1000);
    book.sampleHeatmap(2000);
    const frame = book.heatmap(request);
    expect(frame.columns).toBe(2);
    expect(frame.step).toBe(0.05);
    const [candle] = frame.candles;
    const at = (price: number) => Math.floor(price / frame.step + 1e-7) - candle.base;
    expect(candle.bid[at(99.9)]).toBeCloseTo(999);
    expect(candle.bid[at(98)]).toBeCloseTo(490);
    expect(candle.ask[at(100.1)]).toBeCloseTo(1001);
  });

  it("records once the page has sent the tickSize, before the heatmap is ever asked for", () => {
    const { book } = binanceOnly(liveBook());
    book.open("BTCUSDT", { source: "binance", rpi: false });
    book.sampleHeatmap(0);
    book.setTickSize("0.01");
    book.sampleHeatmap(1000);
    expect(book.heatmap(request).columns).toBe(1);
    // another symbol: its own tickSize is awaited again
    book.open("ETHUSDT", { source: "binance", rpi: false });
    book.sampleHeatmap(2000);
    expect(book.heatmap({ ...request, tickSize: "0.01" }).columns).toBe(0);
  });

  it("echoes the timeframe the candles were bucketed by", () => {
    const { book } = binanceOnly(liveBook());
    book.open("BTCUSDT", { source: "binance", rpi: false });
    expect(book.heatmap({ ...request, tfMs: 900_000 }).tfMs).toBe(900_000);
  });

  it("skips the seconds the book is not live, and starts over on another symbol or source", () => {
    const { state, book } = binanceOnly(liveBook());
    book.open("BTCUSDT", { source: "binance", rpi: false });
    book.heatmap(request);
    book.sampleHeatmap(1000);
    state.binance = "resyncing";
    book.sampleHeatmap(2000);
    expect(book.heatmap(request).columns).toBe(1);
    state.binance = "live";
    book.configure({ source: "sum", rpi: false }); // Bybit absent: shows Binance, the same history
    book.sampleHeatmap(3000);
    expect(book.heatmap(request).columns).toBe(2);
    state.bybit = "live";
    book.sampleHeatmap(4000); // «Сумма» of both books now: another source, the history starts over
    expect(book.heatmap(request).columns).toBe(1);
    expect(book.heatmap(request).since).toBe(4000);
    book.open("ETHUSDT", { source: "binance", rpi: false });
    expect(book.heatmap(request).columns).toBe(0);
  });
});
