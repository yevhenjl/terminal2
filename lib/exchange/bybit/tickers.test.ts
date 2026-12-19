import { expect, test } from "vitest";
import { BybitTickerStore } from "./tickers";

const frame = (type: "snapshot" | "delta", ts: number, data: Record<string, string>) =>
  ({ topic: `tickers.${data.symbol}`, type, ts, cs: 1, data });

test("a snapshot sets the OI, a delta changes only the fields it carries", () => {
  const store = new BybitTickerStore();
  expect(store.apply(frame("snapshot", 1000, { symbol: "BTCUSDT", openInterest: "100.5", openInterestValue: "9000000", lastPrice: "90000" }), 1)).toBe("BTCUSDT");
  expect(store.get("BTCUSDT")).toEqual({ oi: 100.5, oiValue: 9_000_000, ts: 1000, seenAt: 1 });

  // a price-only delta: OI unchanged, nothing reported, but the symbol was seen
  expect(store.apply(frame("delta", 1100, { symbol: "BTCUSDT", lastPrice: "90010" }), 2)).toBeNull();
  expect(store.get("BTCUSDT")).toEqual({ oi: 100.5, oiValue: 9_000_000, ts: 1000, seenAt: 2 });

  // a missing field means unchanged
  store.apply(frame("delta", 1200, { symbol: "BTCUSDT", openInterest: "101" }), 3);
  expect(store.get("BTCUSDT")).toEqual({ oi: 101, oiValue: 9_000_000, ts: 1200, seenAt: 3 });
  store.apply(frame("delta", 1300, { symbol: "BTCUSDT", openInterestValue: "9100000" }), 4);
  expect(store.get("BTCUSDT")).toEqual({ oi: 101, oiValue: 9_100_000, ts: 1300, seenAt: 4 });
});

test("a delta before its snapshot, replies and other topics are ignored", () => {
  const store = new BybitTickerStore();
  expect(store.apply(frame("delta", 1, { symbol: "ETHUSDT", openInterest: "5" }))).toBeNull();
  expect(store.get("ETHUSDT")).toBeNull();
  expect(store.apply({ success: true, ret_msg: "pong", op: "ping" })).toBeNull();
  expect(store.apply({ topic: "orderbook.1.BTCUSDT", type: "snapshot", ts: 1, data: { s: "BTCUSDT" } })).toBeNull();
  expect(store.apply(frame("snapshot", 1, { symbol: "ETHUSDT", openInterest: "x", openInterestValue: "1" }))).toBeNull();
});
