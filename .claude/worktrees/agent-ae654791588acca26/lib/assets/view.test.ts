import { describe, expect, test } from "vitest";
import type { TickerRow } from "@/lib/screener/events";
import { formatPct, formatTurnover, sortRows, visibleSymbols } from "./view";

const row = (symbol: string, over: Partial<TickerRow> = {}): TickerRow => ({
  symbol, last: 1, change5mPct: 0, change24hPct: 0, quoteVolume24h: 50_000_000, ...over,
});

const rows = [
  row("BTCUSDT", { quoteVolume24h: 9e9, change5mPct: 0.1, change24hPct: 1 }),
  row("ETHUSDT", { quoteVolume24h: 5e9, change5mPct: -0.5, change24hPct: -2 }),
  row("SOLUSDT", { quoteVolume24h: 1e9, change5mPct: null, change24hPct: 8 }),
  row("DOGEUSDT", { quoteVolume24h: 2e6, change5mPct: 2, change24hPct: 3 }),
];
const names = (r: TickerRow[]) => r.map((x) => x.symbol);

describe("sortRows (PRD §9)", () => {
  test("by turnover, largest first", () => {
    expect(names(sortRows(rows, "turnover", "desc"))).toEqual(["BTCUSDT", "ETHUSDT", "SOLUSDT", "DOGEUSDT"]);
  });

  test("by ticker, A to Z", () => {
    expect(names(sortRows(rows, "ticker", "asc"))).toEqual(["BTCUSDT", "DOGEUSDT", "ETHUSDT", "SOLUSDT"]);
  });

  test("by 24h change, descending and ascending", () => {
    expect(names(sortRows(rows, "change24h", "desc"))).toEqual(["SOLUSDT", "DOGEUSDT", "BTCUSDT", "ETHUSDT"]);
    expect(names(sortRows(rows, "change24h", "asc"))).toEqual(["ETHUSDT", "BTCUSDT", "DOGEUSDT", "SOLUSDT"]);
  });

  test("a missing 5m change sorts last in either direction", () => {
    expect(names(sortRows(rows, "change5m", "desc"))).toEqual(["DOGEUSDT", "BTCUSDT", "ETHUSDT", "SOLUSDT"]);
    expect(names(sortRows(rows, "change5m", "asc"))).toEqual(["ETHUSDT", "BTCUSDT", "DOGEUSDT", "SOLUSDT"]);
  });

  test("does not change the input", () => {
    const copy = [...rows];
    sortRows(rows, "ticker", "asc");
    expect(rows).toEqual(copy);
  });
});

describe("visibleSymbols: liquidity filter, sort and search together", () => {
  const view = { sort: "turnover" as const, dir: "desc" as const, minQuoteVol: 10_000_000, query: "" };

  test("hides symbols below the 24h turnover threshold (default 10M)", () => {
    expect(visibleSymbols(rows, view)).toEqual(["BTCUSDT", "ETHUSDT", "SOLUSDT"]);
    expect(visibleSymbols(rows, { ...view, minQuoteVol: 0 })).toContain("DOGEUSDT");
  });

  test("search keeps the sort inside each match group", () => {
    const more = [...rows, row("BTCDOMUSDT", { quoteVolume24h: 3e8 })];
    expect(visibleSymbols(more, { ...view, query: "btc" })).toEqual(["BTCUSDT", "BTCDOMUSDT"]);
  });

  test("a search still honours the liquidity filter", () => {
    expect(visibleSymbols(rows, { ...view, query: "doge" })).toEqual([]);
  });
});

describe("formatting", () => {
  test("turnover is compact: 120M", () => {
    expect(formatTurnover(120_400_000)).toBe("120M");
    expect(formatTurnover(9_876_543)).toBe("9.88M");
    expect(formatTurnover(1_250_000_000)).toBe("1.25B");
    expect(formatTurnover(850_000)).toBe("850K");
    expect(formatTurnover(420)).toBe("420");
  });

  test("percent has a sign and two decimals; null is a dash", () => {
    expect(formatPct(1.234)).toBe("+1.23%");
    expect(formatPct(-0.5)).toBe("-0.50%");
    expect(formatPct(0)).toBe("0.00%");
    expect(formatPct(null)).toBe("—");
  });
});
