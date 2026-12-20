import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseRecording } from "@/lib/fixtures/recording";
import { parseBybitSnapshot } from "@/lib/exchange/bybit/orderbook";
import { aggregateBins, aggregateBooks, barFraction, binIndex, binStep, formatUsdt, niceStep } from "./bins";

describe("niceStep", () => {
  it("rounds to the nearest of 1, 2, 2.5, 5 × 10^k", () => {
    expect(niceStep(1)).toBe(1);
    expect(niceStep(1.3)).toBe(1);
    expect(niceStep(1.6)).toBe(2);
    expect(niceStep(2.3)).toBe(2.5);
    expect(niceStep(3.4)).toBe(2.5);
    expect(niceStep(3.7)).toBe(5);
    expect(niceStep(7.5)).toBe(10);
    expect(niceStep(0.0031)).toBe(0.0025);
    expect(niceStep(420)).toBe(500);
  });
});

describe("binStep (PRD §6: Δ = nice(range / (H/4)), whole ticks)", () => {
  it("gives about 4 px per bin", () => {
    // 47 000 – 47 400 over 800 px: 200 bins of 2 USDT
    expect(binStep(47_000, 47_400, 800, 4, "0.1")).toBe(2);
  });

  it("never goes below one tick and is a whole number of ticks", () => {
    expect(binStep(47_000, 47_001, 800, 4, "0.1")).toBe(0.1);
    // nice gives 0.0025, the tick is 0.001: three ticks
    expect(binStep(1, 1.2, 320, 4, "0.001")).toBe(0.003);
    expect(binStep(0.1, 0.1, 800, 4, "0.0001")).toBe(0.0001);
  });

  it("puts a price exactly on a bin edge into the bin it opens", () => {
    expect(binIndex(63_000, 2.5)).toBe(25_200);
    expect(binIndex(0.3, 0.1)).toBe(3);
    expect(binIndex(62_999.9, 2.5)).toBe(25_199);
  });
});

describe("aggregateBins", () => {
  const book = {
    bids: new Map([[100, 2], [99.5, 1], [98.9, 4], [90, 100]]),
    asks: new Map([[100.1, 3], [101.4, 1], [130, 50]]),
  };

  it("sums p·q per bin and side inside the visible range only", () => {
    const { bins, maxUsdt } = aggregateBins(book, { from: 98, to: 102, step: 1, priceDiv: 1 });
    expect(bins).toEqual([
      { from: 98, to: 99, bidUsdt: 98.9 * 4, askUsdt: 0, isWall: false },
      { from: 99, to: 100, bidUsdt: 99.5, askUsdt: 0, isWall: false },
      { from: 100, to: 101, bidUsdt: 200, askUsdt: 100.1 * 3, isWall: false },
      { from: 101, to: 102, bidUsdt: 0, askUsdt: 101.4, isWall: false },
    ]);
    expect(maxUsdt).toBeCloseTo(395.6, 6);
  });

  it("puts Bybit prices on the chart's scale with the mapping multiplier, keeping the USDT", () => {
    // Bybit quotes SHIB, Binance 1000SHIB: Bybit price 0.00001 is 0.01 on the chart (qtyMultiplier 1/1000)
    const shib = { bids: new Map([[0.00001, 1_000_000]]), asks: new Map<number, number>() };
    const { bins } = aggregateBins(shib, { from: 0.009, to: 0.011, step: 0.001, priceDiv: 1 / 1000 });
    expect(bins).toHaveLength(1);
    expect(bins[0].from).toBe(0.01);
    expect(bins[0].bidUsdt).toBeCloseTo(10, 9);
  });
});

describe("aggregateBooks («Сумма»)", () => {
  it("sums a Bybit book on another price unit and a Binance book clipped at its coverage into the same bins", () => {
    // Bybit SHIB (qtyMultiplier 1/1000) and Binance 1000SHIB; Binance's snapshot reached down to 0.0105 only
    const bybit = { bids: new Map([[0.00001, 1_000_000], [0.000011, 500_000]]), asks: new Map<number, number>() };
    const binance = { bids: new Map([[0.0101, 2000], [0.0108, 1000]]), asks: new Map<number, number>() };
    const { bins } = aggregateBooks(
      [{ sides: bybit, priceDiv: 1 / 1000 }, { sides: binance, priceDiv: 1, clip: { bid: 0.0105, ask: null } }],
      { from: 0.0095, to: 0.0115, step: 0.001 },
    );
    expect(bins.map((b) => [b.from, Number(b.bidUsdt.toFixed(6))])).toEqual([[0.01, 10 + 10.8], [0.011, 5.5]]);
  });
});

describe("barFraction (linear / sqrt / log)", () => {
  it("is 1 at N_max and 0 for nothing in every scale", () => {
    for (const scale of ["linear", "sqrt", "log"] as const) {
      expect(barFraction(10, 10, scale)).toBeCloseTo(1, 12);
      expect(barFraction(0, 10, scale)).toBe(0);
    }
  });

  it("lifts small bins more with sqrt and more still with log", () => {
    expect(barFraction(1, 100, "linear")).toBeCloseTo(0.01);
    expect(barFraction(1, 100, "sqrt")).toBeCloseTo(0.1);
    expect(barFraction(1, 100, "log")).toBeCloseTo(Math.log10(1.09));
    expect(barFraction(25, 100, "log")).toBeGreaterThan(barFraction(25, 100, "sqrt"));
  });
});

describe("formatUsdt", () => {
  it("writes 850K and 1.2M", () => {
    expect(formatUsdt(850_400)).toBe("850K");
    expect(formatUsdt(1_234_000)).toBe("1.2M");
    expect(formatUsdt(2_500_000_000)).toBe("2.5B");
  });
});

/**
 * The «manual calculation» of the acceptance criterion: decimal arithmetic on the snapshot's own text (prices and
 * sizes scaled to integers, BigInt sums), bin by bin, with nothing shared with `aggregateBins`.
 */
function manualBins(levels: [string, string][], fromText: string, stepText: string, count: number): bigint[] {
  const scale = (text: string, digits: number): bigint => {
    const [int, frac = ""] = text.split(".");
    return BigInt(int + frac.padEnd(digits, "0").slice(0, digits));
  };
  const P = 8;
  const Q = 8;
  const from = scale(fromText, P);
  const step = scale(stepText, P);
  const sums: bigint[] = Array.from({ length: count }, () => BigInt(0));
  for (const [p, q] of levels) {
    const price = scale(p, P);
    if (price < from) continue;
    const i = Number((price - from) / step);
    if (i >= count) continue;
    sums[i] += price * scale(q, Q);
  }
  // back to USDT ×10^-(P+Q): the caller divides
  return sums;
}

describe("bins of the recorded BTCUSDT snapshot (fixtures/bybit/book-BTCUSDT.jsonl)", () => {
  const recording = parseRecording(readFileSync("fixtures/bybit/book-BTCUSDT.jsonl", "utf8"));
  const snapshot = parseBybitSnapshot((recording.rest[0].body as { result: unknown }).result);
  const book = {
    bids: new Map(snapshot.b.map(([p, q]) => [Number(p), Number(q)] as const)),
    asks: new Map(snapshot.a.map(([p, q]) => [Number(p), Number(q)] as const)),
  };
  const mid = (Number(snapshot.b[0][0]) + Number(snapshot.a[0][0])) / 2;

  it.each([
    ["a 5m-chart zoom (±0.5% on 800 px)", 0.005, 800],
    ["the ±3% window of PRD §6", 0.03, 800],
    ["a tight zoom (±0.05% on 600 px)", 0.0005, 600],
  ])("matches a manual decimal sum within 1%: %s", (_name, halfPct, heightPx) => {
    const step = binStep(mid * (1 - halfPct), mid * (1 + halfPct), heightPx, 4, "0.1");
    const lo = binIndex(mid * (1 - halfPct), step);
    const hi = binIndex(mid * (1 + halfPct), step);
    const { bins } = aggregateBins(book, { from: mid * (1 - halfPct), to: mid * (1 + halfPct), step, priceDiv: 1 });
    const count = hi - lo + 1;
    const fromText = (lo * step).toFixed(1);
    const unit = 10 ** 16;
    const bidManual = manualBins(snapshot.b, fromText, String(step), count);
    const askManual = manualBins(snapshot.a, fromText, String(step), count);
    let compared = 0;
    for (let i = 0; i < count; i++) {
      const bin = bins.find((b) => binIndex(b.from, step) === lo + i);
      const wantBid = Number(bidManual[i]) / unit;
      const wantAsk = Number(askManual[i]) / unit;
      if (wantBid === 0 && wantAsk === 0) {
        expect(bin, `bin ${lo + i} should be empty`).toBeUndefined();
        continue;
      }
      compared++;
      expect(Math.abs((bin?.bidUsdt ?? 0) - wantBid)).toBeLessThanOrEqual(wantBid * 0.01 + 1e-6);
      expect(Math.abs((bin?.askUsdt ?? 0) - wantAsk)).toBeLessThanOrEqual(wantAsk * 0.01 + 1e-6);
    }
    expect(compared).toBeGreaterThan(20);
  });
});
