import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseRecording } from "@/lib/fixtures/recording";
import { parseBybitDelta, parseBybitSnapshot } from "@/lib/exchange/bybit/orderbook";
import { BybitBook, type BybitDelta, type BybitSnapshot } from "./bybit-book";

const delta = (u: number, b: [string, string][] = [], a: [string, string][] = [], seq = u * 10): BybitDelta => ({ u, seq, ts: u, b, a });
const snap = (u: number, b: [string, string][], a: [string, string][]): BybitSnapshot => ({ u, seq: u * 10, ts: u, b, a });

describe("BybitBook synchronisation (Bybit «Full Orderbook» procedure)", () => {
  it("buffers deltas, lays the snapshot under them and applies only the newer ones", () => {
    const book = new BybitBook();
    expect(book.onDelta(delta(10, [["100", "1"]]))).toBe("none");
    expect(book.onDelta(delta(11, [["99", "2"]], [["101", "3"]]))).toBe("none");
    expect(book.state()).toBe("waiting");
    // the snapshot is at u = 10: the delta 10 is already in it, 11 is applied on top
    expect(book.onSnapshot(snap(10, [["100", "5"], ["98", "1"]], [["101", "1"]]))).toBe("live");
    expect(book.updateId()).toBe(11);
    expect([...book.bids]).toEqual([[100, 5], [98, 1], [99, 2]]);
    expect(book.asks.get(101)).toBe(3);
  });

  it("deletes a level whose size is 0 and treats «62998» and «62998.0» as one level", () => {
    const book = new BybitBook();
    book.onDelta(delta(2));
    book.onSnapshot(snap(1, [["62998", "1"], ["62997.5", "2"]], []));
    book.onDelta(delta(3, [["62998.0", "4"], ["62997.5", "0"]]));
    expect([...book.bids]).toEqual([[62998, 4]]);
  });

  it("asks for another snapshot when it is older than the first buffered delta", () => {
    const book = new BybitBook();
    book.onDelta(delta(20));
    expect(book.onSnapshot(snap(15, [["1", "1"]], []))).toBe("stale");
    expect(book.state()).toBe("waiting");
    expect(book.onSnapshot(snap(19, [["1", "1"]], []))).toBe("live");
  });

  it("keeps a snapshot that came before its deltas until the stream reaches it", () => {
    const book = new BybitBook();
    book.onDelta(delta(5));
    expect(book.onSnapshot(snap(7, [["1", "1"]], []))).toBe("early");
    book.onDelta(delta(6));
    expect(book.tryPending()).toBe("early");
    book.onDelta(delta(7, [["2", "1"]]));
    expect(book.tryPending()).toBe("live");
    // the delta 7 is in the snapshot already: not applied twice
    expect(book.bids.has(2)).toBe(false);
    book.onDelta(delta(8, [["2", "1"]]));
    expect(book.bids.get(2)).toBe(1);
  });

  it("drops the book on a missed delta and on u = 1, and ignores old ones", () => {
    const book = new BybitBook();
    book.onDelta(delta(2));
    book.onSnapshot(snap(1, [["1", "1"]], []));
    expect(book.onDelta(delta(2))).toBe("none");
    expect(book.onDelta(delta(3))).toBe("none");
    expect(book.state()).toBe("live");
    expect(book.onDelta(delta(5))).toBe("fetchSnapshot");
    expect(book.state()).toBe("waiting");
    expect(book.bids.size).toBe(0);
    book.onSnapshot(snap(5, [["1", "1"]], []));
    expect(book.state()).toBe("live");
    expect(book.onDelta(delta(1))).toBe("fetchSnapshot");
    expect(book.state()).toBe("waiting");
  });

  it("restarts the buffer at a hole and discards a delta whose seq went down", () => {
    const book = new BybitBook();
    book.onDelta(delta(3));
    book.onDelta(delta(6));
    // a snapshot at 3 cannot reach 6 across the hole
    expect(book.onSnapshot(snap(3, [], []))).toBe("stale");
    book.onDelta(delta(7, [], [], 1));
    expect(book.onSnapshot(snap(6, [], []))).toBe("live");
    expect(book.updateId()).toBe(6);
  });

  it("keeps the snapshot's coverage bounds: the lowest bid and highest ask it reached", () => {
    const book = new BybitBook();
    book.onDelta(delta(2));
    book.onSnapshot(snap(1, [["100", "1"], ["90", "1"]], [["101", "1"], ["130", "1"]]));
    expect(book.coverageBounds()).toEqual({ bid: 90, ask: 130 });
    expect(book.best()).toEqual({ bid: 100, ask: 101 });
  });
});

describe("BybitBook on the recorded BTCUSDT book (fixtures/bybit/book-BTCUSDT.jsonl)", () => {
  const recording = parseRecording(readFileSync("fixtures/bybit/book-BTCUSDT.jsonl", "utf8"));
  const [restA, restB] = recording.rest.filter((e) => e.path === "/v5/market/full_orderbook");
  const a = parseBybitSnapshot((restA.body as { result: unknown }).result);
  const b = parseBybitSnapshot((restB.body as { result: unknown }).result);

  it("matches snapshot B after snapshot A plus the deltas up to B's update id", () => {
    const book = new BybitBook();
    let laidA = false;
    for (const entry of recording.ws) {
      // snapshot A arrives at its recorded moment, between the deltas, as it did live
      if (!laidA && entry.t >= restA.t) {
        laidA = true;
        expect(book.onSnapshot(a)).not.toBe("stale");
      }
      const d = parseBybitDelta(entry.data, "orderbook.full.BTCUSDT");
      expect(d).not.toBeNull();
      if (d!.u > b.u) break;
      expect(book.onDelta(d!)).toBe("none");
      if (book.state() !== "live") book.tryPending();
    }
    expect(book.state()).toBe("live");
    expect(book.updateId()).toBe(b.u);

    // Every level of B is in the book with B's size. B is not the whole book, though: far from the price (−15% bids,
    // +13% asks in this recording) it leaves out some small levels that A had and no delta removed. Inside ±10% of
    // the price, far beyond the strip's ±3%, the two are identical
    const mid = (Number(b.b[0][0]) + Number(b.a[0][0])) / 2;
    const near = (p: number) => Math.abs(p / mid - 1) <= 0.1;
    const expectSide = (ours: Map<number, number>, theirs: [string, string][]) => {
      for (const [p, q] of theirs) expect(ours.get(Number(p)), `level ${p}`).toBe(Number(q));
      const want = theirs.filter(([p]) => near(Number(p)));
      expect([...ours.keys()].filter(near).length).toBe(want.length);
      expect(want.length).toBeGreaterThan(1000);
    };
    expectSide(book.bids, b.b);
    expectSide(book.asks, b.a);
    expect(book.best()).toEqual({ bid: Number(b.b[0][0]), ask: Number(b.a[0][0]) });
  });
});
