import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import exchangeInfo from "@/fixtures/binance/exchangeInfo-universe.json";
import { parseExchangeInfo } from "@/lib/exchange/binance/symbols";
import { parseBybitOiPage } from "./open-interest";
import { mapToBybit, parseInstrumentsPage } from "./symbols";
import { BybitTickerStore } from "./tickers";

// Real Bybit answers recorded by `bun scripts/record-bybit-oi.ts` (the recorder needs api.bybit.com and
// stream.bybit.com). Until they are committed these tests are skipped, never faked.
const DIR = join(process.cwd(), "fixtures", "bybit");
const read = (file: string) => JSON.parse(readFileSync(join(DIR, file), "utf8"));
const haveStream = existsSync(join(DIR, "oi-tickers-vs-rest.json"));
const haveInstruments = existsSync(join(DIR, "instruments-linear.json"));
const T = 300_000;

interface Recording {
  symbols: string[];
  boundary: number;
  frames: { receivedAt: number; frame: { ts: number; data: { symbol: string } } }[];
  rest: Record<string, { body: { result: unknown } }>;
}

/** The stream's OI of `symbol` as of exchange time `at`: every frame up to it applied, snapshot + deltas. */
function streamOiAt(rec: Recording, symbol: string, at: number): number | null {
  const store = new BybitTickerStore();
  for (const { frame } of rec.frames) if (frame.ts <= at) store.apply(frame);
  return store.get(symbol)?.oi ?? null;
}

describe.skipIf(!haveStream)("Bybit OI: the tickers stream against REST (fixture)", () => {
  const rec: Recording = haveStream ? read("oi-tickers-vs-rest.json") : ({} as Recording);

  test("the stream's OI at a 5-minute boundary matches the REST point stamped with it", () => {
    for (const symbol of rec.symbols) {
      const rows = parseBybitOiPage(rec.rest[symbol].body.result).rows;
      const atBoundary = rows.find((r) => r.ts === rec.boundary);
      expect(atBoundary, `${symbol}: REST row at the boundary`).toBeDefined();
      const streamed = streamOiAt(rec, symbol, rec.boundary);
      expect(streamed, `${symbol}: stream value at the boundary`).not.toBeNull();
      const relDiff = Math.abs(streamed! / atBoundary!.oi - 1);
      expect(relDiff, `${symbol}: stream ${streamed} vs REST ${atBoundary!.oi}`).toBeLessThan(0.002);
    }
  });

  test("the REST stamp is the end of its period, as on Binance: closer to the boundary than to the period's start", () => {
    for (const symbol of rec.symbols) {
      const rest = parseBybitOiPage(rec.rest[symbol].body.result).rows.find((r) => r.ts === rec.boundary)!.oi;
      const atEnd = streamOiAt(rec, symbol, rec.boundary)!;
      const atStart = streamOiAt(rec, symbol, rec.boundary - T);
      if (atStart === null || atStart === atEnd) continue; // nothing to tell apart
      expect(Math.abs(rest - atEnd), symbol).toBeLessThanOrEqual(Math.abs(rest - atStart));
    }
  });
});

describe.skipIf(!haveInstruments)("Binance ↔ Bybit mapping on the real instrument lists (fixture)", () => {
  test("the Binance universe fixture maps onto Bybit, prefixes included, each Bybit contract at most once", () => {
    const binance = parseExchangeInfo(exchangeInfo);
    const { instruments } = parseInstrumentsPage(read("instruments-linear.json").result);
    const mapping = mapToBybit(binance, instruments);
    expect(mapping.get("BTCUSDT")).toEqual({ bybitSymbol: "BTCUSDT", qtyMultiplier: 1 });
    expect(mapping.get("1000PEPEUSDT")).toEqual({ bybitSymbol: "1000PEPEUSDT", qtyMultiplier: 1 });
    const targets = [...mapping.values()].map((m) => m.bybitSymbol);
    expect(new Set(targets).size).toBe(targets.length);
  });
});
