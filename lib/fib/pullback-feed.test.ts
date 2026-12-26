import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { StreamClient } from "@/lib/chart/candle-feed";
import type { Candle } from "@/lib/types";
import type { ImpulsePullback } from "./impulse-pullback";
import { PullbackFeed } from "./pullback-feed";

const MIN = 60_000;
const T0 = 1_800_000_000_000;
const candle = (i: number, o: number, c: number, closed = true): Candle =>
  ({ t: T0 + i * MIN, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed });
const history = [...Array.from({ length: 70 }, (_, i) => candle(i, 100, 100)), candle(70, 100, 102, false)];

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0 + 70 * MIN + 1000); });
afterEach(() => vi.useRealTimers());

test("no Impulse, then one from the stream; an update of the volume alone says nothing new", async () => {
  let send: (message: unknown) => void = () => {};
  const off = vi.fn();
  const stream = {
    subscribe: (_route: string, streams: string[], listener: (message: unknown) => void) => { expect(streams).toEqual(["btcusdt@kline_1m"]); send = listener; return off; },
    onStatus: () => () => {}, onReconnected: () => () => {}, getStatus: () => "open",
  } as unknown as StreamClient;
  const live = (c: Candle, q = "1") => send({
    e: "kline", E: c.t, s: "BTCUSDT",
    k: { t: c.t, T: c.t + MIN - 1, s: "BTCUSDT", i: "1m", f: 1, L: 2, o: String(c.o), c: String(c.c), h: String(c.h), l: String(c.l), v: "1", n: 1, x: c.closed, q, V: "1", Q: "1", B: "0" },
  });
  const seen: (ImpulsePullback | null)[] = [];
  const fetchKlines = vi.fn(async () => history);
  const feed = new PullbackFeed({ symbol: "BTCUSDT", mode: "move", stream, fetchKlines, tickSize: () => "0.1", onChange: (grid) => seen.push(grid), log: { info: vi.fn(), warn: vi.fn() } });
  feed.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchKlines).toHaveBeenCalledWith("1m", 310, undefined);
  expect(seen).toEqual([null]);
  live(candle(70, 100, 110, false));
  expect(seen.at(-1)).toMatchObject({ up: true, a: { price: 100 }, b: { price: 110 }, levels: [{ price: 106.2 }, { price: 105 }, { price: 103.8 }] });
  live(candle(70, 100, 110, false), "5");
  expect(seen).toHaveLength(2);
  // a new minute at the same price moves the time of the caption on
  live(candle(71, 110, 110, false));
  expect(seen.at(-1)).toMatchObject({ b: { t: T0 + 70 * MIN }, now: { t: T0 + 71 * MIN, price: 110 } });
  expect(seen).toHaveLength(3);
  feed.stop();
  expect(off).toHaveBeenCalled();
  live(candle(70, 100, 112, false));
  expect(seen).toHaveLength(3);
});
