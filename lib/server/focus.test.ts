import { describe, expect, test } from "vitest";
import { FocusStore, evaluatedSymbols, focusBody } from "./focus";

describe("FocusStore (PRD §3, focus.ttlSec = 60)", () => {
  test("Focus expires after the TTL without a refresh", () => {
    const store = new FocusStore();
    store.report({ symbols: ["BTCUSDT"] }, 0);
    expect(store.symbols(59_999)).toEqual(["BTCUSDT"]);
    expect(store.symbols(60_000)).toEqual([]);
  });

  test("a refresh within the TTL keeps it", () => {
    const store = new FocusStore();
    store.report({ symbols: ["BTCUSDT"] }, 0);
    store.report({ symbols: ["BTCUSDT"] }, 30_000);
    expect(store.symbols(89_999)).toEqual(["BTCUSDT"]);
    expect(store.symbols(90_000)).toEqual([]);
  });

  test("a page's new report replaces its old one; another page keeps its own", () => {
    const store = new FocusStore();
    store.report({ symbols: ["BTCUSDT"], clientId: "a" }, 0);
    store.report({ symbols: ["ETHUSDT", "SOLUSDT", "ETHUSDT"], clientId: "b" }, 0);
    store.report({ symbols: ["XRPUSDT"], clientId: "a" }, 1000);
    expect(store.symbols(2000)).toEqual(["ETHUSDT", "SOLUSDT", "XRPUSDT"]);
    store.report({ symbols: [], clientId: "a" }, 3000);
    expect(store.symbols(4000)).toEqual(["ETHUSDT", "SOLUSDT"]);
    expect(store.symbols(60_500)).toEqual([]); // b was never refreshed
  });

  test("the body takes up to 8 upper-case symbols and an optional page id", () => {
    expect(focusBody.safeParse({ symbols: ["BTCUSDT"] }).success).toBe(true);
    expect(focusBody.safeParse({ symbols: ["BTCUSDT"], clientId: "x" }).success).toBe(true);
    expect(focusBody.safeParse({ symbols: ["btcusdt"] }).success).toBe(false);
    expect(focusBody.safeParse({ symbols: Array(9).fill("BTCUSDT") }).success).toBe(false);
    expect(focusBody.safeParse({}).success).toBe(false);
  });
});

test("keeps at most 32 pages, dropping the one that reported longest ago", () => {
  const store = new FocusStore();
  for (let i = 0; i < 33; i++) store.report({ symbols: [`S${i}USDT`], clientId: `p${i}` }, i);
  store.report({ symbols: ["S1USDT"], clientId: "p1" }, 100); // p1 refreshed: p0 is now the oldest
  store.report({ symbols: ["NEWUSDT"], clientId: "p99" }, 101);
  const symbols = store.symbols(200);
  expect(symbols).toHaveLength(32);
  expect(symbols).not.toContain("S0USDT");
  expect(symbols).not.toContain("S2USDT");
  expect(symbols).toContain("S1USDT");
  expect(symbols).toContain("NEWUSDT");
});

test("evaluated symbols: listed Focus first, then the Candidates, without repeats", () => {
  const listed = new Set(["BTCUSDT", "ETHUSDT", "SOLUSDT"]);
  expect(evaluatedSymbols(["SOLUSDT", "FAKEUSDT"], ["BTCUSDT", "SOLUSDT"], (s) => listed.has(s)))
    .toEqual(["SOLUSDT", "BTCUSDT"]);
  expect(evaluatedSymbols([], [], () => true)).toEqual([]);
});
