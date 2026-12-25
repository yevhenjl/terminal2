import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { StreamClient } from "@/lib/chart/candle-feed";
import type { Candle } from "@/lib/types";
import type { SlopingLine } from "./sloping";
import { SlopingFeed } from "./sloping-feed";

const H4 = 14_400_000;
const T0 = Math.floor(1_800_000_000_000 / H4) * H4;
const y = (k: number) => 110 - 0.1 * k;
const candle = (k: number, over: Partial<Candle> = {}): Candle => ({ t: T0 + k * H4, o: 100, h: 100.5, l: 99.5, c: 100, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed: true, ...over });
const history = Array.from({ length: 61 }, (_, k) => candle(k, { ...([10, 25, 40].includes(k) && { h: y(k) }), closed: k < 60 }));

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0 + 60 * H4 + 1000); });
afterEach(() => vi.useRealTimers());

function setup() {
  let send: (message: unknown) => void = () => {};
  const off = vi.fn();
  const stream = {
    subscribe: (_route: string, streams: string[], listener: (message: unknown) => void) => { expect(streams).toEqual(["btcusdt@kline_4h"]); send = listener; return off; },
    onStatus: () => () => {}, onReconnected: () => () => {}, getStatus: () => "open",
  } as unknown as StreamClient;
  const seen: SlopingLine[][] = [];
  const fetchKlines = vi.fn(async () => history);
  const feed = new SlopingFeed({ symbol: "BTCUSDT", stream, fetchKlines, onChange: (lines) => seen.push(lines), log: { info: vi.fn(), warn: vi.fn() } });
  const live = (c: Candle) => send({
    e: "kline", E: c.t, s: "BTCUSDT",
    k: { t: c.t, T: c.t + H4 - 1, s: "BTCUSDT", i: "4h", f: 1, L: 2, o: String(c.o), c: String(c.c), h: String(c.h), l: String(c.l), v: "1", n: 1, x: c.closed, q: "1", V: "1", Q: "1", B: "0" },
  });
  return { feed, seen, live, off, fetchKlines };
}

test("lines from the 4h candles; the close that breaks one and the way away from it come with the stream", async () => {
  const { feed, seen, live, off, fetchKlines } = setup();
  feed.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchKlines).toHaveBeenCalledWith("4h", 120, undefined);
  expect(seen.at(-1)).toMatchObject([{ edge: "high", touches: 3, brokenAt: null }]);
  live(candle(60, { h: 104.3, c: 104.2, closed: false }));
  expect(seen.at(-1)).toMatchObject([{ brokenAt: null }]); // not closed yet
  live(candle(60, { h: 104.3, c: 104.2 }));
  expect(seen.at(-1)).toMatchObject([{ brokenAt: T0 + 61 * H4, left: false }]);
  live(candle(61, { o: 104.2, h: 105, l: 104, c: 104, closed: false }));
  expect(seen.at(-1)).toMatchObject([{ left: true }]);
  const count = seen.length;
  feed.stop();
  expect(off).toHaveBeenCalled();
  live(candle(61, { c: 104 }));
  expect(seen).toHaveLength(count);
});
