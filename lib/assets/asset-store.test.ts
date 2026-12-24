import { expect, test, vi } from "vitest";
import type { TickerRow } from "@/lib/screener/events";
import { AssetStore } from "./asset-store";

const row = (symbol: string, last = 1): TickerRow => ({ symbol, last, change5mPct: null, change24hPct: 0, quoteVolume24h: 1 });
const names = (store: AssetStore) => store.getRows().map((r) => r.symbol).sort();

test("a snapshot replaces the rows: symbols that left the list disappear", () => {
  const store = new AssetStore();
  store.applySnapshot({ ts: 1, tickers: [row("BTCUSDT"), row("ETHUSDT")] });
  store.applySnapshot({ ts: 2, tickers: [row("BTCUSDT")] });
  expect(names(store)).toEqual(["BTCUSDT"]);
});

test("`tickers` updates the rows it names and leaves the others", () => {
  const store = new AssetStore();
  store.applySnapshot({ ts: 1, tickers: [row("BTCUSDT", 100), row("ETHUSDT", 2000)] });
  store.applyTickers({ ts: 2, tickers: [row("BTCUSDT", 101), row("SOLUSDT", 50)] });
  expect(store.getRows().find((r) => r.symbol === "BTCUSDT")?.last).toBe(101);
  expect(names(store)).toEqual(["BTCUSDT", "ETHUSDT", "SOLUSDT"]);
});

test("start-up numbers fill rows the stream has not delivered yet, and never overwrite live ones", () => {
  const store = new AssetStore();
  store.applyTickers({ ts: 1, tickers: [row("BTCUSDT", 101)] });
  store.seed([row("BTCUSDT", 99), row("ETHUSDT", 2000)]);
  expect(store.getRows().find((r) => r.symbol === "BTCUSDT")?.last).toBe(101);
  expect(names(store)).toEqual(["BTCUSDT", "ETHUSDT"]);
});

test("getRows keeps its identity until something changes, and subscribers hear about changes", () => {
  const store = new AssetStore();
  const listener = vi.fn();
  store.subscribe(listener);
  const empty = store.getRows();
  expect(store.getRows()).toBe(empty);
  store.applyTickers({ ts: 1, tickers: [row("BTCUSDT")] });
  expect(listener).toHaveBeenCalledTimes(1);
  expect(store.getRows()).not.toBe(empty);
});

test("tracks the connection state of the stream", () => {
  const store = new AssetStore();
  expect(store.getConnected()).toBe(false);
  store.setConnected(true);
  expect(store.getConnected()).toBe(true);
});

test("an empty snapshot (the server has no symbol list yet) keeps the start-up rows", () => {
  const store = new AssetStore();
  store.seed([row("BTCUSDT")]);
  store.applySnapshot({ ts: 1, tickers: [] });
  expect(names(store)).toEqual(["BTCUSDT"]);
});

test("start-up numbers that arrive after the stream's snapshot are dropped, so they cannot bring back a delisted symbol", () => {
  const store = new AssetStore();
  store.applySnapshot({ ts: 1, tickers: [row("BTCUSDT")] });
  store.seed([row("DELISTEDUSDT")]);
  expect(names(store)).toEqual(["BTCUSDT"]);
});

test("tells how late the server's prices are, also in a heartbeat without rows, and when they are on time again", () => {
  const store = new AssetStore();
  const listener = vi.fn();
  store.subscribe(listener);
  expect(store.getLateSec()).toBeNull();
  store.applyTickers({ ts: 1, tickers: [], lateMs: 7400 });
  expect(store.getLateSec()).toBe(7);
  expect(listener).toHaveBeenCalledTimes(1);
  store.applySnapshot({ ts: 2, tickers: [], lateMs: 98_000 });
  expect(store.getLateSec()).toBe(98);
  store.applyTickers({ ts: 3, tickers: [] });
  expect(store.getLateSec()).toBeNull();
});
