import { expect, test } from "vitest";
import { chartFromSearch, chartHref } from "./chart-link";

test("the address of a chart reads back; an unknown timeframe is left out, without a symbol there is no chart", () => {
  for (const link of [{ symbol: "龙虾USDT", tf: "15m" as const }, { symbol: "BTCUSDT", tf: "4h" as const }, { symbol: "BTCUSDT" }]) {
    expect(chartFromSearch(new URL(chartHref(link), "http://x").search)).toEqual(link);
  }
  expect(chartFromSearch("?symbol=BTCUSDT&tf=2h")).toEqual({ symbol: "BTCUSDT" });
  for (const search of ["", "?tf=5m", "?symbol=btc&tf=5m"]) expect(chartFromSearch(search), search).toBeNull();
});
