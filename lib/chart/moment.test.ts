import { expect, test } from "vitest";
import { momentFromSearch, momentHref, momentMarker, type ChartMoment } from "./moment";

const moment: ChartMoment = { symbol: "龙虾USDT", t: 1_763_000_123_000, side: "short" };

test("the address of a moment reads back; anything else in it is no moment", () => {
  expect(momentFromSearch(new URL(momentHref(moment), "http://x").search)).toEqual(moment);
  for (const search of ["", "?symbol=btc&t=1&side=long", "?symbol=BTCUSDT&side=long", "?symbol=BTCUSDT&t=soon&side=long", "?symbol=BTCUSDT&t=1", "?symbol=BTCUSDT&t=-5&side=long"]) {
    expect(momentFromSearch(search), search).toBeNull();
  }
});

test("the Signal is marked on its candle, on its symbol's chart only", () => {
  const step = 300_000;
  const at = Math.floor(moment.t / step) * step;
  const candles = [at - step, at, at + step].map((t) => ({ t }));
  expect(momentMarker(moment, moment.symbol, candles, step)).toMatchObject([{ time: at / 1000, position: "aboveBar", shape: "arrowDown" }]);
  expect(momentMarker({ ...moment, side: "long" }, moment.symbol, candles, step)).toMatchObject([{ position: "belowBar", shape: "arrowUp" }]);
  expect(momentMarker(moment, "BTCUSDT", candles, step)).toEqual([]);
  expect(momentMarker(moment, moment.symbol, candles.slice(2), step)).toEqual([]);
  expect(momentMarker(null, moment.symbol, candles, step)).toEqual([]);
});
