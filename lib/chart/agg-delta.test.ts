import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseMarketEvent } from "@/lib/exchange/binance/market-stream";
import type { Candle } from "@/lib/types";
import { AggDeltaCheck, DELTA_CHECK_TOLERANCE_PCT, type AggTrade } from "./agg-delta";

const T = 60_000;
let nextId = 100;
const trade = (time: number, price: number, qty: number, sell: boolean, over: Partial<AggTrade> = {}): AggTrade => {
  const firstId = over.firstId ?? nextId;
  const lastId = over.lastId ?? firstId + 2;
  nextId = lastId + 1;
  return { firstId, lastId, time, price, qty, sellerAggressor: sell };
};
const candle = (t: number, qv: number, takerBuyQv: number, closed = true): Candle => ({
  t, o: 1, h: 1, l: 1, c: 1, v: 1, qv, takerBuyQv, trades: 1, closed,
});

/** A tracker that has already seen a trade of the candle before `t`, so the candle at `t` can be seen whole. */
function primed(t: number) {
  nextId = 100;
  const check = new AggDeltaCheck(T);
  check.addTrade(trade(t - 1, 10, 1, false));
  return check;
}

describe("aggTrade cross-check of the delta (PRD §8)", () => {
  test("a candle seen whole: aggTrade delta equals the kline delta once a later trade proves it complete", () => {
    const check = primed(T);
    check.addTrade(trade(T + 1_000, 100, 3, false)); // buy 300
    check.addTrade(trade(T + 2_000, 100, 1, true)); // sell 100
    expect(check.formingDelta(T)).toBe(200);
    // kline: qv 400, taker buys 300 → Δ = 200
    check.addCandles([candle(T, 400, 300)]);
    expect(check.lastCheck()).toBeNull(); // no trade of the next candle yet
    check.addTrade(trade(2 * T + 10, 100, 1, false));
    expect(check.lastCheck()).toEqual({ t: T, kline: 200, agg: 200, diffPct: 0, ok: true });
  });

  test("a difference above the tolerance is a mismatch, in % of the candle's quote volume", () => {
    const check = primed(T);
    check.addTrade(trade(T + 1_000, 100, 4, false)); // buy 400 → agg Δ = 400
    check.addTrade(trade(2 * T + 1, 100, 1, false));
    check.addCandles([candle(T, 1000, 600)]); // kline Δ = 200
    expect(check.lastCheck()).toMatchObject({ kline: 200, agg: 400, diffPct: 20, ok: false });
    expect(DELTA_CHECK_TOLERANCE_PCT).toBeLessThan(20);
  });

  test("a gap in trade ids leaves the candle unchecked rather than raising a false mismatch", () => {
    const check = primed(T);
    check.addTrade(trade(T + 1_000, 100, 3, false));
    check.addTrade(trade(T + 2_000, 100, 1, true, { firstId: nextId + 5 })); // 5 trades missed
    check.addTrade(trade(2 * T + 1, 100, 1, false));
    check.addCandles([candle(T, 400, 300)]);
    expect(check.lastCheck()).toBeNull();
    expect(check.formingDelta(T)).toBeNull();
  });

  test("a gap spanning several candles leaves every candle it may cover unchecked", () => {
    const check = primed(T);
    check.addTrade(trade(T + 1_000, 100, 1, false));
    check.addTrade(trade(T + 2_000, 100, 1, false));
    // disconnect: the next trade seen is two candles later, ids far ahead
    check.addTrade(trade(3 * T + 1_000, 100, 1, false, { firstId: nextId + 500 }));
    check.addCandles([candle(T, 6000, 0)]);
    expect(check.lastCheck()).toBeNull();
  });

  test("the first candle after the start is never checked: its earlier trades were not seen", () => {
    nextId = 100;
    const check = new AggDeltaCheck(T);
    check.addTrade(trade(T + 30_000, 100, 1, false));
    check.addTrade(trade(2 * T + 1, 100, 1, false));
    check.addCandles([candle(T, 100, 100)]);
    expect(check.lastCheck()).toBeNull();
  });

  test("repeats after a resubscribe are ignored", () => {
    const check = primed(T);
    const t1 = trade(T + 1_000, 100, 3, false);
    check.addTrade(t1);
    check.addTrade(t1);
    expect(check.formingDelta(T)).toBe(300);
  });

  test("the committed recording is thinned (one aggTrade per interval), so no candle counts as seen whole", () => {
    // The fixture recorder keeps at most one message per interval of the aggTrade stream: trade ids have gaps
    const lines = readFileSync("fixtures/recording.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const check = new AggDeltaCheck(300_000);
    let closes = 0;
    for (const line of lines) {
      if (line.type !== "ws") continue;
      const event = line.stream === "btcusdt@aggTrade" ? parseMarketEvent(line.data) : null;
      if (event?.kind === "aggTrade" && event.trade) check.addTrade({ ...event.trade, time: event.time, price: event.price });
      if (line.stream === "btcusdt@kline_5m" && line.data.k.x) {
        const k = line.data.k;
        closes++;
        check.addCandles([candle(k.t, Number(k.q), Number(k.Q))]);
      }
    }
    expect(closes).toBeGreaterThan(3);
    expect(check.lastCheck()).toBeNull();
  });
});
