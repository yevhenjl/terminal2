import { describe, expect, test } from "vitest";
import frames from "@/fixtures/binance/miniTicker-arr.json";
import daily from "@/fixtures/binance/ticker24hr-trimmed.json";
import { parseMiniTickerFrame, parseTicker24hr } from "./tickers";

describe("!miniTicker@arr frame (PRD §2)", () => {
  test("yields one entry per symbol with last price, 24h open, high, low and turnover", () => {
    const sol = parseMiniTickerFrame(frames[0])?.find((t) => t.symbol === "SOLUSDT");
    expect(sol).toEqual({
      symbol: "SOLUSDT", last: 56.06, open24h: 55.7, high24h: 56.33, low24h: 52.91, quoteVolume24h: 1220178310.9844, ts: 1797494740224,
    });
  });

  test("is null for anything that is not a miniTicker array (command replies, other streams)", () => {
    expect(parseMiniTickerFrame({ result: null, id: 1 })).toBeNull();
    expect(parseMiniTickerFrame({ e: "kline" })).toBeNull();
  });

  test("skips an entry that fails validation and keeps the rest", () => {
    const good = frames[0][0];
    const parsed = parseMiniTickerFrame([{ e: "24hrMiniTicker", s: "BADUSDT", c: "oops" }, good]);
    expect(parsed?.map((t) => t.symbol)).toEqual(["USDCUSDT"]);
  });
});

describe("/fapi/v1/ticker/24hr", () => {
  test("keeps last price, 24h change in percent, 24h high, low and turnover", () => {
    const eth = parseTicker24hr(daily).find((t) => t.symbol === "ETHUSDT");
    const raw = daily.find((t) => t.symbol === "ETHUSDT")!;
    expect(eth).toEqual({
      symbol: "ETHUSDT",
      last: Number(raw.lastPrice),
      change24hPct: Number(raw.priceChangePercent),
      high24h: Number(raw.highPrice),
      low24h: Number(raw.lowPrice),
      quoteVolume24h: Number(raw.quoteVolume),
    });
  });

  test("rejects a response that is not an array", () => {
    expect(() => parseTicker24hr({ code: -1 })).toThrow();
  });
});
