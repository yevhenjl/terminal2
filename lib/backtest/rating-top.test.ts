import { expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { compare } from "@/lib/rating/ranking";
import { RatingEngine } from "@/lib/rating/rating-engine";
import { defaultSrThresholds } from "@/lib/settings/schema";
import type { ImpulseRow } from "@/lib/screener/events";
import type { Candle } from "@/lib/types";
import { Benchmark } from "./benchmark";
import { packMinutes } from "./history";
import { SymbolRating, TopLists, type Rated } from "./rating-top";
import { aggregate, HOUR_MS, madeUpMinutes, MIN_MS, seeded } from "./testing/market";

const T = Date.parse("2026-11-12T10:00:00Z");
const rating = { weights: DEFAULTS.rating.weights, thresholds: defaultSrThresholds(), directionMode: "auto" as const };

test("SR of a moment is what the live engine would have without a spread, funding and a Reversal Setup", async () => {
  const minutes = (seed: number) => madeUpMinutes(T - 1500 * MIN_MS, 1500, seed);
  const [btc, coin] = [minutes(3), minutes(4)];
  const hourly = aggregate(madeUpMinutes(T - 20 * 24 * HOUR_MS, 20 * 1440, 9), HOUR_MS).map((c) => ({ ...c, qv: c.qv * 0.4 }));
  const bars = (list: Candle[]) => aggregate(list, 5 * MIN_MS);
  const engine = new RatingEngine({
    ws: { subscribe: () => () => {} }, loadHourly: async () => hourly.filter((c) => c.t < Math.floor(T / 86_400_000) * 86_400_000),
    schedule: () => true, loadFundingInfo: async () => new Map(), oiChangePct: () => 2.5,
    settings: () => ({ ...rating, takerFeeBps: 5 }), log: { info: vi.fn(), warn: vi.fn() },
  });
  const impulse = { id: "i", symbol: "AUSDT", side: "short", state: "active", m5Pct: -6, r5Pct: -5, since: T - 1000, tailSince: null, oiChg15mPct: null, rvol5m: null } as const;
  const at = (ts: number, impulses: ImpulseRow[] = []) => engine.tick({
    ts, universe: new Set(["BTCUSDT", "AUSDT"]), candles5m: (s) => bars(s === "AUSDT" ? coin : btc), turnover: () => 400_000_000,
    lastTickAt: () => ts, impulses, breakouts: [],
  })!.rows.find((r) => r.symbol === "AUSDT")!;
  const live = at(T);
  const withSignal = at(T + 5000, [impulse]);
  const replayed = new SymbolRating("AUSDT", [], new Benchmark(packMinutes(btc)), { rating, feeBps: 5 });
  const bar = { t: T, inUniverse: true, turnover: 400_000_000, candles5m: bars(coin), signal: null, oiChangePct: () => 2.5 };
  // the engine has not loaded its hour profile at the first tick either
  expect(replayed.at(bar)).toMatchObject({ symbol: "AUSDT", sr: live.srRaw, side: live.side, turnover: 400_000_000 });
  expect(replayed.at({ ...bar, signal: { kind: "impulse5m", side: "short" } })).toMatchObject({ sr: withSignal.srRaw, side: "short" });
  expect(withSignal.srRaw).not.toBe(live.srRaw);

  // the profile of the hours takes part once it is there, and only its days before today do
  const withHours = new SymbolRating("AUSDT", hourly, new Benchmark(packMinutes(btc)), { rating, feeBps: 5 }).at(bar)!;
  expect(withHours.sr).not.toBe(live.srRaw);
  const known = hourly.filter((c) => c.t < Math.floor(T / 86_400_000) * 86_400_000);
  expect(new SymbolRating("AUSDT", known, new Benchmark(packMinutes(btc)), { rating, feeBps: 5 }).at(bar)).toEqual(withHours);

  expect(replayed.at({ ...bar, inUniverse: false })).toBeNull();
  expect(replayed.at({ ...bar, candles5m: null })).toBeNull();
  expect(replayed.at({ ...bar, turnover: 5_000_000 })).toBeNull(); // the filters of step 1 hold
});

test("the top of every moment does not depend on the order of the coins, and only the coins in it are traded", () => {
  const random = seeded(5);
  const rows = Array.from({ length: 200 }, (_, i): Rated & { t: number } => ({
    t: i % 10, symbol: `C${i}`, sr: Math.round(random() * 20), eff: Math.round(random() * 3), turnover: Math.round(random() * 3), side: "long",
  }));
  const top = (list: typeof rows) => {
    const lists = new TopLists<Rated>(5);
    const made = vi.fn((rated: Rated) => rated);
    for (const row of list) lists.offer(row.t, row, () => made(row));
    return { all: [...lists.all()], made };
  };
  const { all, made } = top(rows);
  const byDefinition = Array.from({ length: 10 }, (_, t) => rows.filter((r) => r.t === t).sort((a, b) => compare({ ...a, srRaw: a.sr }, { ...b, srRaw: b.sr })).slice(0, 5));
  expect(all).toEqual(byDefinition.flat());
  expect(made.mock.calls.length).toBeLessThan(rows.length);
  const shuffled = [...rows].sort((a, b) => a.t - b.t || (a.symbol < b.symbol ? 1 : -1));
  expect(top(shuffled).all).toEqual(byDefinition.flat());
});
