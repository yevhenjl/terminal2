import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { StreamClient } from "@/lib/chart/candle-feed";
import type { Candle, HtfTF, TF } from "@/lib/types";
import type { StructureModel } from "./structure";
import { StructureFeed } from "./structure-feed";

const MS = { "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 } as const;
type Tf = keyof typeof MS;
const NOW = Math.floor(1_800_000_000_000 / MS["1d"]) * MS["1d"] + 1000;
/** Flat candles around 100, the last one still open. */
const history = (tf: Tf, over: Record<number, Partial<Candle>> = {}, n = 100): Candle[] => Array.from({ length: n }, (_, i) => ({
  t: Math.floor(NOW / MS[tf]) * MS[tf] - (n - 1 - i) * MS[tf], o: 100, h: 100.5, l: 99.5, c: 100, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed: i < n - 1, ...over[i],
}));
const DATA: Record<Tf, Candle[]> = {
  "15m": history("15m", { 60: { l: 98 }, 70: { l: 98.1 } }), "1h": history("1h"),
  "4h": history("4h", { 50: { l: 97 }, 60: { l: 96, c: 96.5 } }), "1d": history("1d", { 50: { h: 103 }, 60: { h: 104, c: 103.5 } }),
};

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => vi.useRealTimers());

function setup(fetchKlines: (tf: TF | HtfTF) => Promise<Candle[]>) {
  const listeners = new Map<string, (message: unknown) => void>();
  const off = vi.fn();
  const stream = {
    subscribe: (_route: string, [name]: string[], listener: (message: unknown) => void) => { listeners.set(name, listener); return off; },
    onStatus: () => () => {}, onReconnected: () => () => {}, getStatus: () => "open",
  } as unknown as StreamClient;
  const seen: StructureModel[] = [];
  const feed = new StructureFeed({ symbol: "BTCUSDT", stream, fetchKlines, onChange: (m) => seen.push(m), log: { info: vi.fn(), warn: vi.fn() } });
  const live = (tf: Tf, over: Partial<Candle>) => {
    const c = { ...DATA[tf].at(-1)!, ...over };
    listeners.get(`btcusdt@kline_${tf}`)!({
      e: "kline", E: c.t, s: "BTCUSDT",
      k: { t: c.t, T: c.t + MS[tf] - 1, s: "BTCUSDT", i: tf, f: 1, L: 2, o: String(c.o), c: String(c.c), h: String(c.h), l: String(c.l), v: "1", n: 1, x: c.closed, q: "1", V: "1", Q: "1", B: "0" },
    });
  };
  return { feed, seen, live, off, listeners };
}

test("each timeframe gives its part; a sweep comes with the close of its candle, not before", async () => {
  const fetchKlines = vi.fn(async (tf: TF | HtfTF) => DATA[tf as Tf]);
  const { feed, seen, live, off, listeners } = setup(fetchKlines);
  feed.start();
  await vi.advanceTimersByTimeAsync(0);
  expect([...listeners.keys()].sort()).toEqual(["btcusdt@kline_15m", "btcusdt@kline_1d", "btcusdt@kline_1h", "btcusdt@kline_4h"]);
  expect(fetchKlines.mock.calls.map(([tf]) => tf).sort()).toEqual(["15m", "1d", "1h", "4h"]);
  expect(seen.at(-1)).toMatchObject({ equals: [{ edge: "low", price: 98, swept: null }], context: { d1: 1, h4: -1, place: 0.5 } });
  live("15m", { l: 97.5, c: 99, closed: false });
  expect(seen.at(-1)).toMatchObject({ equals: [{ swept: null }], context: { place: 0 } });
  live("15m", { l: 97.5, c: 99, closed: true });
  expect(seen.at(-1)?.equals).toMatchObject([{ price: 98, swept: { at: DATA["15m"].at(-1)!.t + MS["15m"], bos: null } }]);
  const count = seen.length;
  feed.stop();
  expect(off).toHaveBeenCalledTimes(4);
  live("15m", { c: 100 });
  expect(seen).toHaveLength(count);
});

test("a timeframe that does not load leaves its part out, the others are shown", async () => {
  const { feed, seen } = setup(async (tf) => { if (tf === "1d" || tf === "1h") throw new Error("503"); return DATA[tf as Tf]; });
  feed.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(seen.at(-1)).toMatchObject({ equals: [{ price: 98 }], blocks: [], context: { d1: null, h4: -1, place: null } });
  feed.stop();
});
