import { expect, test } from "vitest";
import { inPlayRows, type InPlayMarket } from "./in-play";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const market = (symbol: string, over: Partial<InPlayMarket> = {}): InPlayMarket => ({
  symbol, listedAt: NOW - 100 * DAY, high24h: 110, low24h: 100, quoteVolume24h: 20_000_000, ...over,
});
const symbols = (markets: InPlayMarket[]) => inPlayRows(markets, NOW, () => null).map((r) => r.symbol);

test("the range is 24h high / low − 1; the widest comes first, ties by symbol", () => {
  const rows = inPlayRows([
    market("BUSDT"), market("AUSDT"), market("WIDEUSDT", { high24h: 150, low24h: 60 }),
  ], NOW, (s) => (s === "WIDEUSDT" ? 0.12 : null));
  expect(rows.map((r) => r.symbol)).toEqual(["WIDEUSDT", "AUSDT", "BUSDT"]);
  expect(rows[0]).toEqual({ symbol: "WIDEUSDT", rangePct: 150, high24h: 150, low24h: 60, quoteVolume24h: 20_000_000, funding8hPct: 0.12 });
  expect(rows[1].funding8hPct).toBeNull();
});

test("as in the test on history: turnover from 5M, listed for 3 days, no gold or indices, ten rows", () => {
  expect(symbols([
    market("THINUSDT", { quoteVolume24h: 4_999_999 }), market("EDGEUSDT", { quoteVolume24h: 5_000_000 }),
    market("NEWUSDT", { listedAt: NOW - 3 * DAY + 1 }), market("OLDUSDT", { listedAt: NOW - 3 * DAY }), market("UNDATEDUSDT", { listedAt: undefined }),
    market("XAUTUSDT"), market("BTCDOMUSDT"),
  ])).toEqual(["EDGEUSDT", "OLDUSDT", "UNDATEDUSDT"]);
  expect(symbols(Array.from({ length: 30 }, (_, i) => market(`C${i}USDT`, { high24h: 110 + i })))).toEqual(
    Array.from({ length: 10 }, (_, i) => `C${29 - i}USDT`),
  );
});

test("a symbol without its 24h extremes is left out", () => {
  expect(symbols([market("AUSDT", { high24h: 0, low24h: 0 }), market("BUSDT", { low24h: 0 })])).toEqual([]);
});
