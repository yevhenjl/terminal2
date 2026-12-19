import { DEFAULTS } from "@/config/defaults";
import type { Target } from "@/lib/fixtures/record-session";

const SYMBOL = "BTCUSDT";
const TIMEFRAMES = ["1m", "5m", "15m", "1h"] as const;
// openInterestHist periods start at 5m: the 1m chart shows the 5m series (T10)
const OI_PERIODS = ["5m", "15m", "1h"] as const;

// BTCUSDT trades come 10-40 times a second; the header needs the latest price, not every trade
const AGG_TRADE_MIN_INTERVAL_MS = 100;

// The whole-market lists (`ticker/24hr`, `!miniTicker@arr`) are ~70 KB each, once a second: only
// these liquid symbols are kept, which is enough for an asset list to sort and filter
const MARKET_SYMBOLS = new Set([
  "BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "DOGEUSDT", "BNBUSDT", "ADAUSDT", "LINKUSDT",
  "AVAXUSDT", "SUIUSDT", "LTCUSDT", "TRXUSDT",
]);
const onlyMarketSymbols = (rows: unknown): unknown =>
  Array.isArray(rows) ? rows.filter((r) => MARKET_SYMBOLS.has((r as { symbol?: string; s?: string }).symbol ?? (r as { s?: string }).s ?? "")) : rows;

/**
 * What `bun run fixtures:record` captures. Later tickets that add a stream or a REST call
 * extend this list (and the recording is re-recorded), so their e2e tests run from fixtures too.
 *
 * Streams: the 5m kline plus what the header reads (T05): trades, mark price + funding, 24h ticker;
 * and the screener's whole-market feed (T07), cut to a few symbols. REST also holds the open
 * interest (T10).
 * The other timeframes have their history here but no live stream: four kline streams would
 * quadruple the file, and a stream that is not recorded just stays silent in FIXTURES mode.
 */
export const TARGET: Target = {
  rest: [
    { path: "/fapi/v1/exchangeInfo", params: {} },
    { path: "/fapi/v1/fundingInfo", params: {} },
    { path: "/fapi/v1/ticker/24hr", params: {}, transform: onlyMarketSymbols },
    { path: "/fapi/v1/openInterest", params: { symbol: SYMBOL } },
    ...OI_PERIODS.map((period) => ({
      path: "/futures/data/openInterestHist",
      params: { symbol: SYMBOL, period, limit: String(DEFAULTS.oi.pageSize) },
    })),
    ...TIMEFRAMES.map((interval) => ({
      path: "/fapi/v1/klines",
      params: { symbol: SYMBOL, interval, limit: String(DEFAULTS.chart.historyBars) },
    })),
  ],
  streams: [
    { route: "market", name: "btcusdt@kline_5m" },
    { route: "market", name: "btcusdt@aggTrade", minIntervalMs: AGG_TRADE_MIN_INTERVAL_MS },
    { route: "market", name: "btcusdt@markPrice@1s" },
    { route: "market", name: "btcusdt@ticker" },
    { route: "market", name: "!miniTicker@arr", transform: onlyMarketSymbols },
  ],
};
