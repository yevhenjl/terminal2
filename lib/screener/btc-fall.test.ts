import { expect, test, vi } from "vitest";
import type { Candle } from "@/lib/types";
import { btcFall, BtcFallWatch, type FallMarket } from "./btc-fall";

const MIN = 60_000;
const T = 1_800_000_000_000; // the open of the minute that is judged; whole minutes since the epoch
const candle = (t: number, o: number, h: number, l: number, c: number): Candle => ({ t, o, h, l, c, v: 1, qv: 1, takerBuyQv: 0.5, trades: 1, closed: true });
/** 60 calm candles at 100, each `range` wide, and the minute at T. */
const coin = (last: [h: number, l: number, c: number], range = 0.1): Candle[] => [
  ...Array.from({ length: 60 }, (_, i) => candle(T - (60 - i) * MIN, 100, 100 + range / 2, 100 - range / 2, 100)), candle(T, 100, ...last),
];
const btc = (low: number) => coin([100, low, 99.95]);

test("a minute 1.2% deep that closes near its low together with BTC: entry at the close, the take where it fell from, the stop four depths under the limit", () => {
  // 12 average candles of 0.1% are 1.2%, as much as the least depth
  const fall = btcFall(coin([100, 98.5, 98.7]), btc(99.8), T)!;
  expect(fall.price).toBe(98.7);
  expect(fall.take).toBe(100);
  expect(fall.pct).toBeCloseTo(-1.3, 10);
  expect(fall.stop).toBeCloseTo(98.8 * (1 - 4 * 0.012), 10);
});

test("the depth grows with the coin's own candles", () => {
  expect(btcFall(coin([100, 98.5, 98.5], 0.3), btc(99.8), T)).toBeNull(); // 12 × 0.3% = 3.6%
  expect(btcFall(coin([100, 96.2, 96.3], 0.3), btc(99.8), T)?.stop).toBeCloseTo(96.4 * (1 - 4 * 0.036), 10);
});

test("nothing without BTC, for a minute that has come back, or for a low that only touched the level", () => {
  expect(btcFall(coin([100, 98.5, 98.7]), btc(99.89), T)).toBeNull(); // BTC −0.11%
  expect(btcFall(coin([100, 98.5, 98.7]), btc(99.88), T)).not.toBeNull(); // −0.12%
  expect(btcFall(coin([100, 98.5, 99.05]), btc(99.8), T)).toBeNull(); // closed at 0.79 of the depth
  expect(btcFall(coin([100, 98.5, 99.04]), btc(99.8), T)).not.toBeNull(); // 0.8
  expect(btcFall(coin([100, 98.79, 98.9]), btc(99.8), T)).toBeNull(); // not 0.02% through 98.8
});

test("a coin that closes under its own stop is left out: there is no trade to tell of", () => {
  // the limit at 98.8, the stop four depths of 1.2% under it: 94.0576
  expect(btcFall(coin([100, 93, 94.06]), btc(99), T)).not.toBeNull();
  expect(btcFall(coin([100, 93, 94.05]), btc(99), T)).toBeNull();
});

test("a missing candle, of the coin or of BTC, says nothing", () => {
  const fallen = coin([100, 98.5, 98.7]);
  expect(btcFall(fallen.slice(1), btc(99.8), T)).toBeNull();
  expect(btcFall(fallen.filter((_, i) => i !== 30), btc(99.8), T)).toBeNull();
  expect(btcFall(fallen.slice(0, -1), btc(99.8), T)).toBeNull();
  expect(btcFall(fallen, btc(99.8).slice(0, -1), T)).toBeNull();
  // the forming candle of the next minute comes with the answer
  expect(btcFall([...fallen, candle(T + MIN, 98.7, 99, 98, 99)], btc(99.8), T)).not.toBeNull();
});

/** A watch over `coins`, each with the close of its last minute; the clock stands `lateMs` after the minute. */
function setup(coins: Record<string, number>, over: { load?: (symbol: string) => Promise<Candle[]>; btcPct?: number; market?: Partial<FallMarket> } = {}) {
  const told: { symbol: string; pct: number; coins: number }[][] = [];
  const load = vi.fn(over.load ?? (async (symbol: string) => (symbol === "BTCUSDT" ? btc(99.8) : coin([100, coins[symbol] - 0.1, coins[symbol]]))));
  const warn = vi.fn();
  const watch = new BtcFallWatch({ loadMinutes: load, log: { info: vi.fn(), warn }, onFalls: (falls) => told.push(falls.map(({ symbol, pct, coins: n }) => ({ symbol, pct: Math.round(pct * 100) / 100, coins: n }))) });
  const market = (): FallMarket[] => Object.entries(coins).map(([symbol, c]) => ({ symbol, quoteVolume24h: 5e6, movePct: c - 100, ...over.market }));
  const step = (ts: number, live = true) => watch.step(ts, live, () => ({ btcLowPct: over.btcPct ?? -0.2, coins: market() }));
  return { watch, told, load, warn, step };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

test("asked once, at the first second of the next minute, the deepest first and no more than five", async () => {
  const { step, told, load } = setup({ A: 98.7, B: 97, C: 98, D: 98.5, E: 96, F: 97.5, G: 98.6 });
  step(T + 58_000);
  step(T + 59_000);
  expect(load).not.toHaveBeenCalled();
  step(T + MIN + 300);
  step(T + MIN + 1300);
  await settled();
  expect(load).toHaveBeenCalledTimes(8); // seven coins and BTC
  expect(told).toEqual([[{ symbol: "E", pct: -4, coins: 7 }, { symbol: "B", pct: -3, coins: 7 }, { symbol: "F", pct: -2.5, coins: 7 }, { symbol: "C", pct: -2, coins: 7 }, { symbol: "D", pct: -1.5, coins: 7 }]]);
});

test("no request for a calm coin, one below 3M, BTC itself, when BTC stood still or when the prices of the minute are not known", async () => {
  const minute = async (s: ReturnType<typeof setup>, live = true) => { s.step(T + 59_000, live); s.step(T + MIN, live); await settled(); return s.load.mock.calls.length; };
  expect(await minute(setup({ A: 99.3 }))).toBe(0);
  expect(await minute(setup({ A: 98 }, { market: { quoteVolume24h: 2.9e6 } }))).toBe(0);
  expect(await minute(setup({ BTCUSDT: 98 }))).toBe(0);
  expect(await minute(setup({ A: 98 }, { btcPct: -0.05 }))).toBe(0);
  expect(await minute(setup({ A: 98 }), false)).toBe(0);
  expect(await minute(setup({ A: 98 }))).toBe(2);
});

test("the first look after a start is in the middle of a minute: that one is not judged", async () => {
  const s = setup({ A: 98 });
  s.step(T + MIN + 20_000);
  await settled();
  expect(s.load).not.toHaveBeenCalled();
});

test("a coin is told of once in 30 minutes, after a restart too", async () => {
  const s = setup({ A: 98 });
  const at = async (minute: number) => { s.load.mockImplementation(async (symbol) => (symbol === "BTCUSDT" ? btc(99.8) : coin([100, 97.9, 98])).map((c) => ({ ...c, t: c.t + minute * MIN }))); s.step(T + minute * MIN + 59_000); s.step(T + (minute + 1) * MIN); await settled(); return s.told.length; };
  expect(await at(0)).toBe(1);
  expect(await at(29)).toBe(1);
  expect(await at(30)).toBe(2);
  const restarted = setup({ A: 98, B: 98 });
  restarted.watch.toldOf("A", T - 10 * MIN);
  restarted.step(T + 59_000);
  restarted.step(T + MIN);
  await settled();
  expect(restarted.told).toEqual([[{ symbol: "B", pct: -2, coins: 1 }]]);
});

test("a coin whose candles fail is left out, and one that does not answer keeps the others waiting 5 seconds at most", async () => {
  vi.useFakeTimers();
  try {
    const s = setup({ A: 98, B: 97, C: 96 }, {
      load: (symbol) => symbol === "A" ? Promise.reject(new Error("down")) : symbol === "B" ? new Promise(() => {}) : Promise.resolve(symbol === "BTCUSDT" ? btc(99.8) : coin([100, 95.9, 96])),
    });
    s.step(T + 59_000);
    s.step(T + MIN);
    await vi.advanceTimersByTimeAsync(4900);
    expect(s.told).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(s.told).toEqual([[{ symbol: "C", pct: -4, coins: 1 }]]);
    expect(s.warn).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

test("when the whole market falls, the candles of the 40 deepest coins are asked for", async () => {
  const s = setup(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`C${i}`, 98.5 - i * 0.1])));
  s.step(T + 59_000);
  s.step(T + MIN);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const asked = s.load.mock.calls.map(([symbol]) => symbol).filter((symbol) => symbol !== "BTCUSDT");
  expect(asked).toHaveLength(40);
  expect(asked).toContain("C59");
  expect(asked).not.toContain("C19");
});
