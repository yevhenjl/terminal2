import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseRecording } from "@/lib/fixtures/recording";
import { parseBinanceDepthMessage, parseBinanceSnapshot } from "@/lib/exchange/binance/depth";
import { BinanceBook, type BinanceDepthEvent, type BinanceSnapshot } from "./binance-book";

const ev = (U: number, u: number, pu: number, b: [string, string][] = [], a: [string, string][] = []): BinanceDepthEvent => ({ U, u, pu, ts: u, b, a });
const snap = (lastUpdateId: number, bids: [string, string][], asks: [string, string][] = []): BinanceSnapshot => ({ lastUpdateId, ts: lastUpdateId, bids, asks });

describe("BinanceBook synchronisation (PRD §2 «Локальная книга заявок»)", () => {
  it("drops events older than the snapshot, starts at the one with U ≤ lastUpdateId ≤ u and applies the rest", () => {
    const book = new BinanceBook();
    book.onEvent(ev(1, 5, 0, [["100", "9"]]));
    book.onEvent(ev(6, 10, 5, [["99", "2"]]));
    book.onEvent(ev(11, 15, 10, [["100", "0"]], [["101", "3"]]));
    expect(book.state()).toBe("waiting");
    // the snapshot is at 8: event 1–5 is older (dropped), 6–10 straddles it, 11–15 follows
    expect(book.onSnapshot(snap(8, [["100", "5"], ["98", "1"]], [["101", "1"]]))).toBe("live");
    expect(book.updateId()).toBe(15);
    expect([...book.bids].sort((x, y) => y[0] - x[0])).toEqual([[99, 2], [98, 1]]);
    expect(book.asks.get(101)).toBe(3);
    expect(book.coverageBounds()).toEqual({ bid: 98, ask: 101 });
  });

  it("asks for another snapshot when the stream has moved past it", () => {
    const book = new BinanceBook();
    book.onEvent(ev(20, 25, 19));
    expect(book.onSnapshot(snap(15, [["1", "1"]]))).toBe("stale");
    expect(book.state()).toBe("waiting");
    expect(book.onSnapshot(snap(22, [["1", "1"]]))).toBe("live");
  });

  it("keeps a snapshot newer than everything buffered until the stream reaches it", () => {
    const book = new BinanceBook();
    book.onEvent(ev(1, 5, 0));
    expect(book.onSnapshot(snap(7, [["1", "1"]]))).toBe("early");
    book.onEvent(ev(6, 9, 5, [["2", "1"]]));
    expect(book.tryPending()).toBe("live");
    expect(book.bids.get(2)).toBe(1);
  });

  it("drops the book when pu does not chain to the previous u, and ignores old events", () => {
    const book = new BinanceBook();
    book.onEvent(ev(1, 5, 0));
    book.onSnapshot(snap(3, [["1", "1"]]));
    expect(book.onEvent(ev(1, 5, 0))).toBe("none");
    expect(book.onEvent(ev(6, 8, 5))).toBe("none");
    expect(book.onEvent(ev(12, 14, 11))).toBe("fetchSnapshot");
    expect(book.state()).toBe("waiting");
    expect(book.bids.size).toBe(0);
    // the event that showed the break is kept: a snapshot at 13 fits it
    expect(book.onSnapshot(snap(13, [["5", "1"]]))).toBe("live");
  });

  it("forgets the buffer before a break while waiting", () => {
    const book = new BinanceBook();
    book.onEvent(ev(1, 5, 0));
    book.onEvent(ev(9, 12, 8));
    // a snapshot at 4 would need event 1–5, which can no longer be chained to 9–12
    expect(book.onSnapshot(snap(4, [["1", "1"]]))).toBe("stale");
  });
});

describe("BinanceBook on the recorded BTCUSDT book (fixtures/binance/book-BTCUSDT.jsonl)", () => {
  const recording = parseRecording(readFileSync("fixtures/binance/book-BTCUSDT.jsonl", "utf8"));
  for (const [path, stream] of [["/fapi/v1/depth", "btcusdt@depth@100ms"], ["/fapi/v1/rpiDepth", "btcusdt@rpiDepth@500ms"]] as const) {
    it(`${path} A plus ${stream} up to B's lastUpdateId equals B inside both snapshots' coverage`, () => {
      const [restA, restB] = recording.rest.filter((e) => e.path === path);
      const a = parseBinanceSnapshot(restA.body);
      const b = parseBinanceSnapshot(restB.body);
      const book = new BinanceBook();
      let laidA = false;
      let events = 0;
      for (const entry of recording.ws) {
        if (entry.stream !== stream) continue;
        if (!laidA && entry.t >= restA.t) {
          laidA = true;
          expect(book.onSnapshot(a)).not.toBe("stale");
        }
        const e = parseBinanceDepthMessage({ stream, data: entry.data }, stream);
        expect(e).not.toBeNull();
        // stop at the event that contains B's id: B is the book after it
        if (e!.U > b.lastUpdateId) break;
        expect(book.onEvent(e!)).toBe("none");
        if (book.state() !== "live") book.tryPending();
        events++;
        if (e!.u >= b.lastUpdateId) break;
      }
      expect(book.state()).toBe("live");
      expect(events).toBeGreaterThan(50);
      // B is the book at exactly lastUpdateId; the stream event that straddles it may carry a few later changes, so the
      // comparison allows the levels that event touched
      const last = recording.ws.filter((x) => x.stream === stream).map((x) => parseBinanceDepthMessage({ stream, data: x.data }, stream)!)
        .find((x) => x.U <= b.lastUpdateId && x.u >= b.lastUpdateId);
      const touched = new Set([...(last?.b ?? []), ...(last?.a ?? [])].map(([p]) => Number(p)));
      const lowBid = Math.max(Number(a.bids.at(-1)![0]), Number(b.bids.at(-1)![0]));
      const highAsk = Math.min(Number(a.asks.at(-1)![0]), Number(b.asks.at(-1)![0]));
      const check = (ours: Map<number, number>, theirs: [string, string][], inside: (p: number) => boolean) => {
        const want = new Map(theirs.map(([p, q]) => [Number(p), Number(q)]).filter(([p]) => inside(p) && !touched.has(p)) as [number, number][]);
        const have = new Map([...ours].filter(([p]) => inside(p) && !touched.has(p)));
        expect(have).toEqual(want);
        expect(want.size).toBeGreaterThan(100);
      };
      check(book.bids, b.bids, (p) => p >= lowBid);
      check(book.asks, b.asks, (p) => p <= highAsk);
    });
  }
});
