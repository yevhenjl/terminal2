import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { parseRecording } from "@/lib/fixtures/recording";
import { parseBinanceDepthMessage, parseBinanceSnapshot } from "@/lib/exchange/binance/depth";
import { parseBybitDelta, parseBybitSnapshot } from "@/lib/exchange/bybit/orderbook";
import type { BookBin } from "@/lib/types";
import { BinanceBook } from "./binance-book";
import type { BinanceBookEngine, BinanceBookKind } from "./binance-engine";
import type { BybitBookEngine } from "./book-engine";
import { BybitBook } from "./bybit-book";
import { OrderBook } from "./order-book";
import { findWalls, formatAbsorb, imbalance, median, robustZ, wallMarketContext, WallTracker, type WallCandidate } from "./walls";

const CFG = DEFAULTS.book.wall;

describe("median, robust z", () => {
  it("median of odd and even lists", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(0);
  });
  it("z = (x − median) / (1.4826·MAD); MAD 0 makes anything above the median an outlier", () => {
    expect(robustZ(14.8260, 0, 1)).toBeCloseTo(10, 4);
    expect(robustZ(5, 5, 0)).toBe(0);
    expect(robustZ(6, 5, 0)).toBe(Infinity);
  });
});

describe("findWalls: rules 1 and 2 of PRD §6", () => {
  // mid 1000, bins of 1 USDT price: ±3% is 970..1030, ±1% is 990..1010
  const mid = 1000;
  const bins = (values: Map<number, number>, side: "bid" | "ask" = "bid"): BookBin[] =>
    [...values].sort((a, b) => a[0] - b[0]).map(([from, u]) => ({
      from, to: from + 1, bidUsdt: side === "bid" ? u : 0, askUsdt: side === "ask" ? u : 0, isWall: false,
    }));
  const flat = (from: number, to: number, usdt: (p: number) => number) => {
    const m = new Map<number, number>();
    for (let p = from; p < to; p++) m.set(p, usdt(p));
    return m;
  };

  it("a bin far above its neighbours and above the depth floor is a Wall", () => {
    const m = flat(970, 1000, (p) => 4000 + (p % 3) * 500);
    m.set(980, 300_000);
    const walls = findWalls({ bins: bins(m), mid });
    expect(walls.map((w) => [w.side, w.from, w.usdt])).toEqual([["bid", 980, 300_000]]);
    expect(walls[0].price).toBe(980.5);
  });

  it("fewer than 20 non-zero bins in the window: no Walls on that side", () => {
    const m = flat(981, 1000, () => 4000);
    m.set(985, 300_000);
    expect(m.size).toBe(19);
    expect(findWalls({ bins: bins(m), mid })).toEqual([]);
    m.set(975, 4000);
    expect(findWalls({ bins: bins(m), mid })).toHaveLength(1);
  });

  it("zero bins and bins past ±3% or past the coverage do not count", () => {
    const m = flat(970, 1000, () => 4000);
    m.set(985, 300_000);
    for (let p = 900; p < 970; p++) m.set(p, 4000);
    m.set(950, 0);
    // coverage ends at 982: 18 bins (982..999) are left, so no Walls
    expect(findWalls({ bins: bins(m), mid, coverage: { bid: 982, ask: null } })).toEqual([]);
    expect(findWalls({ bins: bins(m), mid, coverage: { bid: 975, ask: null } })).toHaveLength(1);
  });

  it("an outlier below 25 000 USDT is not a Wall", () => {
    const m = flat(970, 1000, () => 1000);
    m.set(985, 24_000);
    expect(findWalls({ bins: bins(m), mid })).toEqual([]);
    m.set(985, 25_000);
    expect(findWalls({ bins: bins(m), mid })).toHaveLength(1);
  });

  it("an outlier below 5 × the median bin within ±1% is not a Wall", () => {
    // ±1% (990..1010) holds 20 000 bins → floor 100 000; the far bins are small so the z-score alone would pass
    const m = flat(970, 1000, (p) => (p >= 990 ? 20_000 : 1000));
    m.set(975, 99_000);
    expect(findWalls({ bins: bins(m), mid })).toEqual([]);
    m.set(975, 100_000);
    expect(findWalls({ bins: bins(m), mid }).map((w) => w.from)).toEqual([975]);
  });

  it("asks are judged among asks only", () => {
    const askSide = bins(flat(1001, 1030, () => 3000), "ask");
    const bidSide = bins(flat(970, 1000, () => 500_000));
    askSide.find((b) => b.from === 1010)!.askUsdt = 200_000;
    const walls = findWalls({ bins: [...bidSide, ...askSide], mid });
    expect(walls.map((w) => [w.side, w.from])).toEqual([["ask", 1010]]);
  });

  it("the z threshold is 4", () => {
    // 20 bins 100 000 + 1000·i and small bins within ±1%, so the depth floor stays at 25 000; the top bin (970) is
    // raised to z 3.99 and 4.01 — it stays the largest, so the median and MAD do not move
    const m = flat(970, 1000, (p) => (p >= 990 ? 1000 : 100_000 + (989 - p) * 1000));
    const values = [...m.values()];
    const med = median(values);
    const mad = median(values.map((v) => Math.abs(v - med)));
    m.set(970, med + 3.99 * 1.4826 * mad);
    expect(findWalls({ bins: bins(m), mid }).map((w) => w.from)).toEqual([]);
    m.set(970, med + 4.01 * 1.4826 * mad);
    expect(findWalls({ bins: bins(m), mid }).map((w) => w.from)).toEqual([970]);
  });
});

describe("WallTracker: 30 s persistence, zoom, «снята»", () => {
  const cand = (from: number, to: number, usdt = 100_000, side: "bid" | "ask" = "bid"): WallCandidate =>
    ({ side, from, to, price: (from + to) / 2, usdt, z: 10 });
  const ctx = (now: number, mid = 100, left = 0) => ({ now, mid, sideUsdt: () => left });

  it("a Wall is «новая» until it has held 30 s", () => {
    const t = new WallTracker();
    expect(t.update([cand(98, 98.1)], ctx(0)).walls[0]).toMatchObject({ confirmed: false, ageSec: 0 });
    expect(t.update([cand(98, 98.1)], ctx(29_900)).walls[0].confirmed).toBe(false);
    const w = t.update([cand(98, 98.1)], ctx(30_000)).walls[0];
    expect(w).toMatchObject({ confirmed: true, ageSec: 30, firstSeen: 0 });
  });

  it("keeps the age across a zoom (another step: overlapping range, same side)", () => {
    const t = new WallTracker();
    t.update([cand(98, 98.1)], ctx(0));
    expect(t.update([cand(97.5, 98.5)], ctx(20_000)).walls[0].firstSeen).toBe(0);
    expect(t.update([cand(98.05, 98.06)], ctx(31_000)).walls[0].confirmed).toBe(true);
    // the other side at the same price is another Wall
    expect(t.update([cand(98.05, 98.06, 1e5, "ask")], ctx(32_000)).walls[0].firstSeen).toBe(32_000);
  });

  it("a flicker shorter than the grace keeps the age; a longer gap starts it over", () => {
    const t = new WallTracker();
    t.update([cand(98, 98.1)], ctx(0));
    expect(t.update([], ctx(1000)).walls).toEqual([]);
    expect(t.update([cand(98, 98.1)], ctx(2000)).walls[0].firstSeen).toBe(0);
    t.update([], ctx(3000));
    t.update([], ctx(3000 + CFG.graceSec * 1000 + 1));
    expect(t.update([cand(98, 98.1)], ctx(6000)).walls[0].firstSeen).toBe(6000);
  });

  it("a confirmed Wall gone more than 0.1% from mid with its USDT gone: «снята» for a few seconds", () => {
    const t = new WallTracker();
    t.update([cand(98, 98.1)], ctx(0));
    t.update([cand(98, 98.1)], ctx(31_000));
    t.update([], ctx(32_000));
    const gone = 31_000 + CFG.graceSec * 1000 + 1;
    const { pulled } = t.update([], ctx(gone, 100, 10_000));
    expect(pulled).toEqual([{ side: "bid", price: 98.05, usdt: 100_000, at: gone }]);
    expect(t.update([], ctx(gone + CFG.pulledShowSec * 1000)).pulled).toHaveLength(1);
    expect(t.update([], ctx(gone + CFG.pulledShowSec * 1000 + 1)).pulled).toEqual([]);
  });

  it("no «снята» for a Wall filled at the price, one that only shrank, or one still «новая»", () => {
    const run = (opts: { mid: number; left: number; heldMs: number }) => {
      const t = new WallTracker();
      t.update([cand(98, 98.1)], ctx(0));
      t.update([cand(98, 98.1)], ctx(opts.heldMs));
      return t.update([], ctx(opts.heldMs + CFG.graceSec * 1000 + 1, opts.mid, opts.left)).pulled;
    };
    expect(run({ mid: 100, left: 0, heldMs: 31_000 })).toHaveLength(1);
    // 98.05 within 0.1% of mid 98.1: the price came to it and ate it
    expect(run({ mid: 98.1, left: 0, heldMs: 31_000 })).toEqual([]);
    // 60% of it still there: it only fell under the thresholds
    expect(run({ mid: 100, left: 60_000, heldMs: 31_000 })).toEqual([]);
    expect(run({ mid: 100, left: 0, heldMs: 10_000 })).toEqual([]);
  });

  it("no «снята» for a Wall the price reached and then left within the grace", () => {
    const t = new WallTracker();
    t.update([cand(98, 98.1)], ctx(0));
    t.update([cand(98, 98.1)], ctx(31_000));
    // the price comes down to it and eats it, then bounces 2% away before the grace is over
    t.update([], ctx(31_500, 98.06));
    expect(t.update([], ctx(31_000 + CFG.graceSec * 1000 + 1, 100)).pulled).toEqual([]);
  });

  it("distance in % and ATR, absorb time from the 1m turnover", () => {
    const t = new WallTracker();
    const w = t.update([cand(98, 98.1, 300_000)], { ...ctx(0), atr: 0.5, qvPerMin: 100_000 }).walls[0];
    expect(w.distPct).toBeCloseTo(1.95, 9);
    expect(w.distAtr).toBeCloseTo(3.9, 9);
    expect(w.absorbSec).toBe(180);
    expect(formatAbsorb(w.absorbSec!)).toBe("≈ 3 мин");
    expect(formatAbsorb(40)).toBe("≈ 40 с");
    expect(formatAbsorb(7200)).toBe("≈ 2 ч");
    const bare = new WallTracker().update([cand(98, 98.1)], ctx(0)).walls[0];
    expect([bare.distAtr, bare.absorbSec]).toEqual([null, null]);
  });
});

/** Engines that hand out fixed books. */
function orderBook(bybitBook: BybitBook | BinanceBook | null, binanceBook: BinanceBook | null, opts: { priceDiv?: number; clock?: () => number; bybitLive?: () => boolean; binanceNow?: () => BinanceBook } = {}) {
  const live = () => bybitBook !== null && (opts.bybitLive?.() ?? true);
  const bybit = {
    status: () => (bybitBook ? (live() ? "live" : "resyncing") : "absent"),
    liveBook: () => (live() ? { book: bybitBook, priceDiv: opts.priceDiv ?? 1 } : null),
    open: () => {}, close: () => {}, rebuild: () => {},
  } as unknown as BybitBookEngine;
  const binance = {
    status: () => (binanceBook ? "live" : "loading"),
    book: (kind: BinanceBookKind) => (kind === "depth" ? (opts.binanceNow?.() ?? binanceBook) : null),
    setRpi: () => {}, open: () => {}, close: () => {}, rebuild: () => {},
  } as unknown as BinanceBookEngine;
  return new OrderBook(bybit, binance, opts.clock ?? (() => 0));
}

/** A live Binance-algorithm book laid from one snapshot (price, qty as text). */
function bookOf(bids: [string, string][], asks: [string, string][]): BinanceBook {
  const book = new BinanceBook();
  book.onEvent({ U: 1, u: 2, pu: 0, ts: 1, b: [], a: [] });
  book.onSnapshot({ lastUpdateId: 1, ts: 1, bids, asks });
  return book;
}

describe("imbalance (PRD §6 «Дисбаланс стакана»)", () => {
  it("I = (B − A) / (B + A)", () => {
    expect(imbalance(300, 100)).toBe(0.5);
    expect(imbalance(0, 100)).toBe(-1);
    expect(imbalance(0, 0)).toBeNull();
  });

  it("sums the bids and asks within ±0.5% and ±1% of mid", () => {
    const book = new BinanceBook();
    book.onEvent({ U: 1, u: 2, pu: 0, ts: 1, b: [], a: [] });
    // mid 100: ±0.5% is 99.5..100.5, ±1% is 99..101
    book.onSnapshot({
      lastUpdateId: 1, ts: 1,
      bids: [["99.9", "10"], ["99.5", "4"], ["99.2", "20"], ["98", "100"]],
      asks: [["100.1", "3"], ["100.6", "50"], ["101", "1"], ["102", "100"]],
    });
    const ob = orderBook(null, book);
    ob.open("X", { source: "binance", rpi: false });
    const frame = ob.frame({ from: 99, to: 101, heightPx: 200, tickSize: "0.1" });
    expect(frame.mid).toBeCloseTo(100, 9);
    const b05 = 99.9 * 10 + 99.5 * 4;
    const a05 = 100.1 * 3;
    const b1 = b05 + 99.2 * 20;
    const a1 = a05 + 100.6 * 50 + 101;
    expect(frame.imbalance[0].pct).toBe(0.5);
    expect(frame.imbalance[0].value).toBeCloseTo((b05 - a05) / (b05 + a05), 12);
    expect(frame.imbalance[1].value).toBeCloseTo((b1 - a1) / (b1 + a1), 12);
    // the snapshot reaches 98 and 102: both bands are covered
    expect(frame.imbalance.map((i) => i.partial)).toEqual([false, false]);
  });
});

describe("OrderBook: Walls over the source's books", () => {
  // mid ≈ 100: 30 bid levels of ≈ 10 000 USDT from 97.0 to 99.9 and a Wall of ≈ 294 000 at 98.0
  // best first, as the exchange sends them (the last level is the coverage edge)
  const bids: [string, string][] = Array.from({ length: 30 }, (_, i): [string, string] => [(97 + i / 10).toFixed(1), i === 10 ? "3000" : "100"]).reverse();
  const view = { from: 99, to: 101, heightPx: 80, tickSize: "0.1" };

  it("a book of «Сумма» dropping out starts the Walls over instead of calling them pulled", () => {
    let now = 0;
    let bybitLive = true;
    const ob = orderBook(bookOf(bids, [["100.1", "1"]]), bookOf(bids, [["100.1", "1"]]), { clock: () => now, bybitLive: () => bybitLive });
    ob.open("X", { source: "sum", rpi: false });
    expect(ob.frame(view).walls.map((w) => [w.side, w.from])).toEqual([["bid", 98]]);
    now = 40_000;
    expect(ob.frame(view).walls[0].confirmed).toBe(true);
    // Bybit resyncs: the bins now hold Binance alone; the Wall is new again and nothing reads as pulled
    bybitLive = false;
    const frame = ob.frame(view);
    expect(frame.pulled).toEqual([]);
    expect(frame.walls[0]).toMatchObject({ confirmed: false, ageSec: 0 });
    now = 50_000;
    expect(ob.frame(view).pulled).toEqual([]);
  });

  it("a pulled Wall is found on the chart's price scale; one that stands is not, whatever the division leaves", () => {
    for (const priceDiv of [1, 10, 0.001, 0.0001]) {
      for (let at = 22; at < 30; at++) {
        const levels = Array.from({ length: 30 }, (_, i): [string, string] => [
          String(Number(((97 + i / 10) * priceDiv).toPrecision(10))), String((i === at ? 3000 : 100) / priceDiv),
        ]).reverse();
        const wallPrice = Number(levels[29 - at][0]);
        const bybit = bookOf(levels, [[String(Number((100.1 * priceDiv).toPrecision(10))), String(1 / priceDiv)]]);
        let now = 0;
        const ob = orderBook(bybit, null, { clock: () => now, priceDiv });
        ob.open("X", { source: "bybit", rpi: false });
        // within 0.5% of mid 100, where H07 looks
        const near = at >= 25 && at < 29; // the best bid itself may have been filled
        const frames = (until: number) => {
          let found = 0;
          for (; now <= until; now += 500) found = Math.max(found, ob.frame(view).vanished.length);
          return found;
        };
        expect(frames(36_000)).toBe(0);
        (bybit.bids as Map<number, number>).delete(wallPrice);
        expect(frames(40_000)).toBe(near ? 1 : 0);
      }
    }
  });

  const near = bids.map(([p]): [string, string] => [p, p === "99.7" ? "3000" : "100"]);

  it("a new Binance snapshot that no longer reaches the Wall is no pull", () => {
    let now = 0;
    let binance = bookOf(near, [["100.1", "1"]]);
    const ob = orderBook(bookOf(bids, [["100.1", "1"]]), null, { clock: () => now, binanceNow: () => binance });
    ob.open("X", { source: "sum", rpi: false });
    for (; now <= 35_000; now += 500) ob.frame(view);
    binance = bookOf(near.filter(([p]) => Number(p) >= 99.8), [["100.1", "1"]]);
    for (; now <= 40_000; now += 500) expect(ob.frame(view).vanished).toEqual([]);
  });

  it("a pull is not told about the next symbol", () => {
    let now = 0;
    const book = bookOf(near, [["100.1", "1"]]);
    const ob = orderBook(null, book, { clock: () => now });
    ob.open("X", { source: "binance", rpi: false });
    for (; now <= 35_000; now += 500) ob.frame(view);
    (book.bids as Map<number, number>).delete(99.7);
    for (; now <= 38_000; now += 500) ob.frame(view);
    expect(ob.frame(view).vanished).toHaveLength(1);
    ob.open("Y", { source: "binance", rpi: false });
    expect(ob.frame(view).vanished).toEqual([]);
  });

  it("a pull counts for the Wall that stands there next; a resync keeps the count, another source or symbol does not", () => {
    let now = 0;
    let bybitLive = true;
    const bybit = bookOf(near, [["100.1", "1"]]);
    const ob = orderBook(bybit, bookOf(bids, [["100.1", "1"]]), { clock: () => now, bybitLive: () => bybitLive });
    ob.open("X", { source: "sum", rpi: false });
    const until = (end: number) => {
      let frame = ob.frame(view);
      for (; now <= end; now += 500) frame = ob.frame(view);
      return frame.walls.find((w) => w.from === 99.7)?.pulls;
    };
    // stands 10 s, so it is never confirmed
    expect(until(10_000)).toBe(0);
    (bybit.bids as Map<number, number>).delete(99.7);
    expect(until(15_000)).toBeUndefined();
    (bybit.bids as Map<number, number>).set(99.7, 3000);
    expect(until(16_000)).toBe(1);
    bybitLive = false;
    until(18_000);
    bybitLive = true;
    expect(until(20_000)).toBe(1);
    ob.configure({ source: "bybit", rpi: false });
    expect(until(21_000)).toBe(0);
  });

  it("a book of «Сумма» dropping out is no pull", () => {
    let now = 0;
    let bybitLive = true;
    const ob = orderBook(bookOf(near, [["100.1", "1"]]), bookOf(bids, [["100.1", "1"]]), { clock: () => now, bybitLive: () => bybitLive });
    ob.open("X", { source: "sum", rpi: false });
    for (; now <= 35_000; now += 500) ob.frame(view);
    bybitLive = false;
    for (; now <= 40_000; now += 500) expect(ob.frame(view).vanished).toEqual([]);
  });

  it("the Walls' time runs on while the book is quiet", () => {
    let now = 1000;
    const ob = orderBook(null, bookOf(bids, [["100.1", "1"]]), { clock: () => now });
    ob.open("X", { source: "binance", rpi: false });
    expect(ob.frame(view).walls[0].ageSec).toBe(0);
    now = 31_000;
    expect(ob.frame(view).walls[0]).toMatchObject({ ageSec: 30, confirmed: true });
  });

  it("imbalance on the chart's price scale (priceDiv) and only inside a book's coverage; «≈» when none covers the band", () => {
    // a Bybit-side book quoted ×2 (as SHIB vs 1000SHIB): 200 there is 100 on the chart
    const bybitBook = bookOf([["199.6", "10"], ["198", "50"]], [["200.4", "5"], ["202", "40"]]);
    const ob = orderBook(bybitBook, null, { priceDiv: 2 });
    ob.open("X", { source: "bybit", rpi: false });
    const f = ob.frame(view);
    expect(f.mid).toBeCloseTo(100, 9);
    // ±0.5% of 100: chart 99.8 and 100.2 are in, 99 and 101 only in ±1%
    expect(f.imbalance[0].value).toBeCloseTo((199.6 * 10 - 200.4 * 5) / (199.6 * 10 + 200.4 * 5), 12);
    expect(f.imbalance[1].value).toBeCloseTo((199.6 * 10 + 198 * 50 - 200.4 * 5 - 202 * 40) / (199.6 * 10 + 198 * 50 + 200.4 * 5 + 202 * 40), 12);
    expect(f.imbalance.map((i) => i.partial)).toEqual([false, false]);
    // Binance alone, its snapshot ending at 99.4 / 100.6: ±1% reaches past it; levels the stream added beyond are not counted
    const binance = bookOf([["99.9", "10"], ["99.4", "1"]], [["100.1", "10"], ["100.6", "1"]]);
    binance.onEvent({ U: 3, u: 3, pu: 2, ts: 2, b: [["99.2", "1000"]], a: [] });
    const ob2 = orderBook(null, binance);
    ob2.open("X", { source: "binance", rpi: false });
    const g = ob2.frame(view);
    expect(g.imbalance.map((i) => i.partial)).toEqual([false, true]);
    const b = 99.9 * 10 + 99.4;
    const a = 100.1 * 10 + 100.6;
    expect(g.imbalance[1].value).toBeCloseTo((b - a) / (b + a), 12);
  });
});

describe("Walls on the recorded BTCUSDT books (fixtures/{bybit,binance}/book-BTCUSDT.jsonl)", () => {
  const bybitRec = parseRecording(readFileSync("fixtures/bybit/book-BTCUSDT.jsonl", "utf8"));
  const binanceRec = parseRecording(readFileSync("fixtures/binance/book-BTCUSDT.jsonl", "utf8"));
  const start = bybitRec.startedAt;

  /** Both books, stepped through the recordings up to a given moment. */
  function replay() {
    const bybit = new BybitBook();
    const bybitSnap = bybitRec.rest.find((e) => e.path === "/v5/market/full_orderbook")!;
    bybit.onSnapshot(parseBybitSnapshot((bybitSnap.body as { result: unknown }).result));
    const binance = new BinanceBook();
    const binanceSnap = binanceRec.rest.find((e) => e.path === "/fapi/v1/depth")!;
    const stream = "btcusdt@depth@100ms";
    const binanceWs = binanceRec.ws.filter((e) => e.stream === stream);
    let i = 0;
    let j = 0;
    let laid = false;
    return {
      bybit, binance,
      to(at: number) {
        for (; i < bybitRec.ws.length && bybitRec.startedAt + bybitRec.ws[i].t <= at; i++) {
          const e = bybitRec.ws[i];
          bybit.onDelta(parseBybitDelta(e.data, e.stream)!);
          if (bybit.state() !== "live") bybit.tryPending();
        }
        for (; j < binanceWs.length && binanceRec.startedAt + binanceWs[j].t <= at; j++) {
          const e = binanceWs[j];
          if (!laid && e.t >= binanceSnap.t) {
            laid = true;
            binance.onSnapshot(parseBinanceSnapshot(binanceSnap.body));
          }
          binance.onEvent(parseBinanceDepthMessage({ stream, data: e.data }, stream)!);
          if (binance.state() !== "live") binance.tryPending();
        }
      },
    };
  }

  it("every Wall of a frame obeys rules 1 and 2, recomputed by hand from the frame's bins", () => {
    const r = replay();
    r.to(start + 30_000);
    const ob = orderBook(r.bybit, r.binance);
    ob.open("BTCUSDT", { source: "sum", rpi: false });
    const best = r.binance.best();
    const mid0 = (best.bid! + best.ask!) / 2;
    // a zoom of ±0.4% on an 800 px pane
    const view = { from: mid0 * 0.996, to: mid0 * 1.004, heightPx: 800, tickSize: "0.1" };
    const frame = ob.frame(view);
    const mid = frame.mid!;
    expect(Math.abs(mid / mid0 - 1)).toBeLessThan(0.0005);
    // the same frame over ±3% (the wide window): recompute every bin's verdict
    const wideFrame = orderBook(r.bybit, r.binance);
    wideFrame.open("BTCUSDT", { source: "sum", rpi: false });
    const wide = wideFrame.frame({ ...view, from: mid * 0.97, to: mid * 1.03, heightPx: 800 * 7.5 });
    expect(wide.step).toBe(frame.step);
    let checked = 0;
    for (const side of ["bid", "ask"] as const) {
      const usdt = (b: BookBin) => (side === "bid" ? b.bidUsdt : b.askUsdt);
      const inWindow = wide.bins.filter((b) => usdt(b) > 0 && Math.abs((b.from + b.to) / 2 / mid - 1) <= 0.03);
      expect(inWindow.length).toBeGreaterThanOrEqual(20);
      // «Сумма»: the stats come from where both books have levels (Binance's coverage), here ≥ 20 bins
      const common = frame.coverage.find((c) => c.exchange === "binance")!;
      const edge = side === "bid" ? common.bid! : common.ask!;
      const stats = inWindow.filter((b) => (side === "bid" ? (b.from + b.to) / 2 >= edge : (b.from + b.to) / 2 <= edge));
      expect(stats.length).toBeGreaterThanOrEqual(20);
      expect(stats.length).toBeLessThan(inWindow.length);
      const values = stats.map(usdt);
      const med = median(values);
      const mad = median(values.map((v) => Math.abs(v - med)));
      const near = stats.filter((b) => Math.abs((b.from + b.to) / 2 / mid - 1) <= 0.01).map(usdt);
      const floor = Math.max(25_000, 5 * median(near));
      const want = inWindow.filter((b) => usdt(b) >= floor && (usdt(b) - med) / (1.4826 * mad) >= 4).map((b) => b.from);
      const got = frame.walls.filter((w) => w.side === side).map((w) => w.from);
      expect(got).toEqual(want);
      checked += want.length;
    }
    // the real BTC book has Walls on this zoom
    expect(checked).toBeGreaterThan(0);
    // a visible Wall is flagged on its bin
    for (const w of frame.walls) {
      const bin = frame.bins.find((b) => b.from === w.from);
      if (bin) expect(bin.isWall).toBe(true);
    }
    expect(frame.bins.filter((b) => b.isWall).length).toBe(frame.walls.filter((w) => w.from >= view.from - frame.step && w.to <= view.to + frame.step).length);
  });

  it("a Wall that holds through the recording is confirmed after 30 s of book time", () => {
    const r = replay();
    const ob = orderBook(r.bybit, r.binance);
    ob.open("BTCUSDT", { source: "sum", rpi: false });
    let firstFrameTs = 0;
    let frame = null as ReturnType<OrderBook["frame"]> | null;
    for (let t = start + 2000; t <= start + 58_000; t += 500) {
      r.to(t);
      const best = r.binance.best();
      const mid = (best.bid! + best.ask!) / 2;
      frame = ob.frame({ from: mid * 0.99, to: mid * 1.01, heightPx: 800, tickSize: "0.1", atr: 50, qvPerMin: 5e6 });
      if (!firstFrameTs && frame.ts) firstFrameTs = frame.ts;
      for (const w of frame.walls) expect(w.confirmed).toBe(frame.ts - w.firstSeen >= 30_000);
    }
    const confirmed = frame!.walls.filter((w) => w.confirmed);
    expect(confirmed.length).toBeGreaterThan(0);
    for (const w of confirmed) {
      expect(w.distAtr).toBeCloseTo((Math.abs(w.price - frame!.mid!)) / 50, 9);
      expect(w.absorbSec).toBeCloseTo((w.usdt / 5e6) * 60, 9);
    }
  });
});

describe("wallMarketContext", () => {
  const candle = (i: number, closed = true) =>
    ({ t: i * 300_000, o: 100, h: 101, l: 99, c: 100, v: 1, qv: 600_000, takerBuyQv: 0, trades: 1, closed });
  it("ATR(14) and the hour's average 1m turnover from 12 closed 5m candles", () => {
    const candles = [...Array.from({ length: 30 }, (_, i) => candle(i)), candle(30, false)];
    const ctx = wallMarketContext(candles, 300_000);
    expect(ctx.atr).toBeCloseTo(2, 9);
    expect(ctx.qvPerMin).toBeCloseTo(120_000, 6);
  });
  it("null where the candles do not reach", () => {
    expect(wallMarketContext([candle(0)], 300_000)).toEqual({ atr: null, qvPerMin: null });
  });
});
