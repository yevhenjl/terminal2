import { describe, expect, test } from "vitest";
import klines from "@/fixtures/binance/klines-BTCUSDT-5m-120.json";
import { parseKlineRows } from "@/lib/exchange/binance/klines";
import type { Candle } from "@/lib/types";
import { buildCvdLine, buildDeltaBars, buildVolumeView, VOLUME_SMA_PERIOD, volumeColors } from "./volume-series";

const T = 300_000;
const candle = (i: number, over: Partial<Candle> = {}): Candle => ({
  t: i * T, o: 100, h: 110, l: 90, c: 105, v: 10, qv: 1000, takerBuyQv: 500, trades: 1, closed: true, ...over,
});
const flat = (n: number, over: Partial<Candle> = {}) => Array.from({ length: n }, (_, i) => candle(i, over));
const view = (candles: Candle[], unit: "usdt" | "coins" = "usdt", nowMs = 0) =>
  buildVolumeView(candles, { unit, tfMs: T, nowMs });

describe("volume bars", () => {
  test("match Binance: USDT is quoteAssetVolume (field 7), coins is volume (field 5), per candle, on the candle's time", () => {
    // fixtures/binance/klines-BTCUSDT-5m-120.json is a REST response exactly as Binance sent it
    const rows = klines.rows as unknown as string[][];
    const candles = parseKlineRows(rows, klines.fetchedAt);
    const usdt = view(candles, "usdt").bars;
    const coins = view(candles, "coins").bars;
    expect(usdt).toHaveLength(rows.length);
    rows.forEach((row, i) => {
      expect(usdt[i].time).toBe(Number(row[0]) / 1000);
      expect(usdt[i].value).toBe(Number(row[7]));
      expect(coins[i].value).toBe(Number(row[5]));
    });
  });

  test("coloured by the candle: close >= open is green, below is red", () => {
    const { bars } = view([candle(0, { c: 100 }), candle(1, { c: 99 }), candle(2, { c: 101 })]);
    expect(bars.map((b) => b.color)).toEqual([
      volumeColors.up.normal, volumeColors.down.normal, volumeColors.up.normal,
    ]);
  });
});

describe("SMA20 of volume", () => {
  test("is the mean of the last 20 volumes, shown only after the 3·20-candle warm-up", () => {
    const candles = flat(70).map((c, i) => ({ ...c, qv: i + 1 }));
    const { sma } = view(candles);
    expect(sma).toHaveLength(70);
    expect(sma.slice(0, 59).every((p) => !("value" in p))).toBe(true); // whitespace, same times
    expect(sma[0].time).toBe(0);
    // index 59 averages indexes 40..59, i.e. qv 41..60
    expect((sma[59] as { value: number }).value).toBe((41 + 60) / 2);
    expect((sma[69] as { value: number }).value).toBe((51 + 70) / 2);
    expect(VOLUME_SMA_PERIOD).toBe(20);
  });
});

describe("anomalous volume", () => {
  const base = flat(70).map((c) => ({ ...c, qv: 1000 }));

  test("a bar above 2×SMA20 is drawn brighter", () => {
    // SMA at the last candle = (19·1000 + 5000)/20 = 1200; 2×SMA = 2400 < 5000
    const bars = view([...base, candle(70, { qv: 5000 })]).bars;
    expect(bars[70].color).toBe(volumeColors.up.bright);
    expect(bars[69].color).toBe(volumeColors.up.normal);
  });

  test("steady volume is never anomalous: the bar equals SMA20, not twice it", () => {
    expect(view(base).bars.every((b) => b.color === volumeColors.up.normal)).toBe(true);
  });

  test("no highlight before the SMA is shown", () => {
    const early = flat(30).map((c, i) => ({ ...c, qv: i === 29 ? 1e9 : 1 }));
    expect(view(early).bars[29].color).toBe(volumeColors.up.normal);
  });
});

describe("projection tail of the forming candle", () => {
  const closed = flat(10);
  const forming = candle(10, { closed: false, qv: 1000, v: 2 });
  const at = (fraction: number) => forming.t + fraction * T;

  test("none in the first 25% of the candle", () => {
    expect(view([...closed, forming], "usdt", at(0.2)).projection).toBeNull();
  });

  test("V_now · T / elapsed from 25% on, on the forming candle's time, semi-transparent", () => {
    const p = view([...closed, forming], "usdt", at(0.5)).projection;
    expect(p).toEqual({ time: forming.t / 1000, value: 2000, color: volumeColors.up.tail });
  });

  test("works in coins and takes the candle's colour", () => {
    const p = view([...closed, { ...forming, c: 90 }], "coins", at(0.5)).projection;
    expect(p).toEqual({ time: forming.t / 1000, value: 4, color: volumeColors.down.tail });
  });

  test("none for a closed last candle", () => {
    expect(view(closed, "usdt", at(0.5)).projection).toBeNull();
  });

  test("the forming candle is highlighted when its projection is above 2×SMA20", () => {
    const history = flat(70).map((c) => ({ ...c, qv: 1000 }));
    const f = candle(70, { closed: false, qv: 1500 }); // projected 3000 at half time
    expect(view([...history, f], "usdt", f.t + 0.5 * T).bars[70].color).toBe(volumeColors.up.bright);
    // without a projection (first 25%) the 1500 so far is below 2×SMA20 ≈ 2150
    expect(view([...history, f], "usdt", f.t + 0.1 * T).bars[70].color).toBe(volumeColors.up.normal);
  });
});

describe("delta bars and CVD line (PRD §8)", () => {
  test("delta: around zero, green up for buys, red down for sells", () => {
    const bars = buildDeltaBars([candle(0, { takerBuyQv: 700 }), candle(1, { takerBuyQv: 200 })]);
    expect(bars).toEqual([
      { time: 0, value: 400, color: volumeColors.up.normal },
      { time: 300, value: -600, color: volumeColors.down.normal },
    ]);
  });

  test("CVD: whitespace before the anchor, running sum from it", () => {
    const line = buildCvdLine([candle(0, { takerBuyQv: 700 }), candle(1, { takerBuyQv: 200 }), candle(2, { takerBuyQv: 600 })], { from: 1 });
    expect(line).toEqual([{ time: 0 }, { time: 300, value: -600 }, { time: 600, value: -400 }]);
  });
});
