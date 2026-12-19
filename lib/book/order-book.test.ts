import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseRecording } from "@/lib/fixtures/recording";
import { parseBinanceDepthMessage, parseBinanceSnapshot } from "@/lib/exchange/binance/depth";
import { parseBybitDelta, parseBybitSnapshot } from "@/lib/exchange/bybit/orderbook";
import type { BookSource } from "@/lib/types";
import { BinanceBook } from "./binance-book";
import type { BinanceBookEngine, BinanceBookKind } from "./binance-engine";
import type { BookStatus, BybitBookEngine } from "./book-engine";
import { BybitBook } from "./bybit-book";
import { OrderBook } from "./order-book";

/** Engines that only hand out books and statuses, and remember what was opened. */
function stubs(bybitBook: BybitBook | null, binanceBook: BinanceBook | null, rpiBook: BinanceBook | null = null) {
  const state = { bybit: "live" as BookStatus, binance: "live" as BookStatus, open: new Set<string>(), rpi: false };
  const bybit = {
    status: () => state.bybit,
    liveBook: () => (state.bybit === "live" && bybitBook ? { book: bybitBook, priceDiv: 1 } : null),
    open: () => state.open.add("bybit"), close: () => state.open.delete("bybit"), rebuild: () => {},
  } as unknown as BybitBookEngine;
  const binance = {
    status: () => state.binance,
    book: (kind: BinanceBookKind) => (state.binance !== "live" ? null : kind === "depth" ? binanceBook : state.rpi ? rpiBook : null),
    setRpi: (on: boolean) => { state.rpi = on; },
    open: () => state.open.add("binance"), close: () => state.open.delete("binance"), rebuild: () => {},
  } as unknown as BinanceBookEngine;
  return { state, book: new OrderBook(bybit, binance) };
}

describe("OrderBook: the Book Source (PRD §6)", () => {
  it("opens only the engines the source needs", () => {
    const { state, book } = stubs(null, null);
    book.open("BTCUSDT", { source: "sum", rpi: false });
    expect([...state.open].sort()).toEqual(["binance", "bybit"]);
    book.configure({ source: "binance", rpi: false });
    expect([...state.open]).toEqual(["binance"]);
    book.configure({ source: "bybit", rpi: false });
    expect([...state.open]).toEqual(["bybit"]);
  });

  it("shows Binance alone for «Сумма» while the symbol is not on Bybit; «Bybit» then says so", () => {
    const { state, book } = stubs(null, null);
    state.bybit = "absent";
    book.open("FOOUSDT", { source: "sum", rpi: false });
    const view = { from: 1, to: 2, heightPx: 100, tickSize: "0.01" };
    expect(book.frame(view).source).toBe("binance");
    expect(book.frame(view).exchanges).toEqual([{ exchange: "binance", status: "live" }]);
    expect(book.status()).toBe("live");
    book.configure({ source: "bybit", rpi: false });
    expect(book.status()).toBe("absent");
  });

  it("draws the live book of a sum while the other one is still loading, and says which one is", () => {
    const binance = new BinanceBook();
    binance.onEvent({ U: 1, u: 2, pu: 0, ts: 1, b: [], a: [] });
    binance.onSnapshot({ lastUpdateId: 1, ts: 1, bids: [["100", "1"]], asks: [["101", "1"]] });
    const { state, book } = stubs(new BybitBook(), binance);
    state.bybit = "resyncing";
    book.open("BTCUSDT", { source: "sum", rpi: false });
    const frame = book.frame({ from: 99, to: 102, heightPx: 120, tickSize: "0.1" });
    expect(frame.status).toBe("resyncing");
    expect(frame.exchanges).toEqual([{ exchange: "bybit", status: "resyncing" }, { exchange: "binance", status: "live" }]);
    expect(frame.bins.reduce((s, b) => s + b.bidUsdt, 0)).toBe(100);
    expect(frame.coverage.map((c) => c.exchange)).toEqual(["binance"]);
  });
});

describe("«Сумма» on the recorded books (fixtures/{bybit,binance}/book-BTCUSDT.jsonl, recorded together)", () => {
  const bybitRec = parseRecording(readFileSync("fixtures/bybit/book-BTCUSDT.jsonl", "utf8"));
  const binanceRec = parseRecording(readFileSync("fixtures/binance/book-BTCUSDT.jsonl", "utf8"));
  // both books as they stood at the same moment, 30 s into the recording
  const at = bybitRec.startedAt + 30_000;

  const bybit = new BybitBook();
  const bybitA = bybitRec.rest.find((e) => e.path === "/v5/market/full_orderbook")!;
  bybit.onSnapshot(parseBybitSnapshot((bybitA.body as { result: unknown }).result));
  for (const e of bybitRec.ws) {
    if (bybitRec.startedAt + e.t > at) break;
    bybit.onDelta(parseBybitDelta(e.data, e.stream)!);
    if (bybit.state() !== "live") bybit.tryPending();
  }
  const binanceBook = (path: string, stream: string) => {
    const book = new BinanceBook();
    const restA = binanceRec.rest.find((e) => e.path === path)!;
    let laid = false;
    for (const e of binanceRec.ws) {
      if (e.stream !== stream) continue;
      if (binanceRec.startedAt + e.t > at) break;
      if (!laid && e.t >= restA.t) {
        laid = true;
        book.onSnapshot(parseBinanceSnapshot(restA.body));
      }
      book.onEvent(parseBinanceDepthMessage({ stream, data: e.data }, stream)!);
      if (book.state() !== "live") book.tryPending();
    }
    return book;
  };
  const binance = binanceBook("/fapi/v1/depth", "btcusdt@depth@100ms");
  const rpi = binanceBook("/fapi/v1/rpiDepth", "btcusdt@rpiDepth@500ms");
  const mid = (binance.best().bid! + binance.best().ask!) / 2;
  const view = { from: mid * 0.996, to: mid * 1.004, heightPx: 800, tickSize: "0.1" };

  it("builds both books live from the recording", () => {
    expect(bybit.state()).toBe("live");
    expect(binance.state()).toBe("live");
    expect(rpi.state()).toBe("live");
    // the two exchanges quote the same BTC within a few dollars
    expect(Math.abs(bybit.best().bid! / binance.best().bid! - 1)).toBeLessThan(0.001);
  });

  it("each bin of «Сумма» equals the Bybit bin plus the Binance bin", () => {
    const frameOf = (source: BookSource) => {
      const { book } = stubs(bybit, binance);
      book.open("BTCUSDT", { source, rpi: false });
      return book.frame(view);
    };
    const sum = frameOf("sum");
    const by = new Map(frameOf("bybit").bins.map((b) => [b.from, b]));
    const bn = new Map(frameOf("binance").bins.map((b) => [b.from, b]));
    expect(sum.source).toBe("sum");
    expect(sum.bins.length).toBeGreaterThan(100);
    expect(bn.size).toBeGreaterThan(100);
    for (const bin of sum.bins) {
      const want = (by.get(bin.from)?.bidUsdt ?? 0) + (bn.get(bin.from)?.bidUsdt ?? 0);
      const wantAsk = (by.get(bin.from)?.askUsdt ?? 0) + (bn.get(bin.from)?.askUsdt ?? 0);
      expect(bin.bidUsdt).toBeCloseTo(want, 6);
      expect(bin.askUsdt).toBeCloseTo(wantAsk, 6);
    }
    // every bin of either exchange is in the sum
    for (const from of [...by.keys(), ...bn.keys()]) expect(sum.bins.some((b) => b.from === from)).toBe(true);
    expect(sum.coverage.map((c) => c.exchange)).toEqual(["bybit", "binance"]);
    // the 1000 Binance levels stop well inside ±0.4% here, Bybit's go far beyond
    const binanceCov = sum.coverage[1];
    expect(binanceCov.bid! / mid - 1).toBeGreaterThan(-0.004);
    expect(sum.coverage[0].bid! / mid - 1).toBeLessThan(-0.1);
  });

  it("the RPI layer is what the RPI book holds above the plain book, never negative", () => {
    const plain = new BinanceBook();
    plain.onEvent({ U: 1, u: 2, pu: 0, ts: 1, b: [], a: [] });
    plain.onSnapshot({ lastUpdateId: 1, ts: 1, bids: [["100", "1"], ["99", "2"]], asks: [["101", "1"]] });
    const withRpi = new BinanceBook();
    withRpi.onEvent({ U: 1, u: 2, pu: 0, ts: 1, b: [], a: [] });
    withRpi.onSnapshot({ lastUpdateId: 1, ts: 1, bids: [["100", "3"], ["99", "1"]], asks: [["101", "2"]] });
    const small = stubs(null, plain, withRpi).book;
    small.open("X", { source: "binance", rpi: true });
    const bins = small.frame({ from: 98, to: 102, heightPx: 160, tickSize: "1" }).bins;
    expect(bins.map((b) => [b.from, b.bidUsdt, b.rpiBidUsdt, b.askUsdt, b.rpiAskUsdt])).toEqual([
      [99, 198, 0, 0, 0], [100, 100, 200, 0, 0], [101, 0, 0, 101, 101],
    ]);
  });

  it("the RPI layer on the recording: the per-level excess of the RPI book, never negative", () => {
    const { book } = stubs(bybit, binance, rpi);
    book.open("BTCUSDT", { source: "binance", rpi: true });
    const frame = book.frame(view);
    expect(frame.rpi).toBe(true);
    for (const bin of frame.bins) {
      expect(bin.rpiBidUsdt).toBeGreaterThanOrEqual(0);
      expect(bin.rpiAskUsdt).toBeGreaterThanOrEqual(0);
      expect(bin.rpiUsdt).toBeCloseTo((bin.rpiBidUsdt ?? 0) + (bin.rpiAskUsdt ?? 0), 9);
    }
    // the same excess computed level by level over the view and both books' coverage (on this BTC recording it is
    // small: RPI orders are thin and short-lived)
    const lo = Math.max(binance.coverageBounds().bid!, rpi.coverageBounds().bid!, view.from);
    const hi = Math.min(binance.coverageBounds().ask!, rpi.coverageBounds().ask!, view.to);
    let want = 0;
    for (const [side, base] of [[rpi.bids, binance.bids], [rpi.asks, binance.asks]] as const) {
      for (const [p, q] of side) if (p >= lo && p <= hi) want += p * Math.max(0, q - (base.get(p) ?? 0));
    }
    expect(frame.bins.reduce((s, b) => s + (b.rpiUsdt ?? 0), 0)).toBeCloseTo(want, 3);
  });
});
