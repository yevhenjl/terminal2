import { expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import type { ComponentKey } from "@/lib/rating/score";
import type { BacktestDecile, Candle } from "@/lib/types";
import { calibrate, judgeDeciles, RatingSnapshots, toGrid, walkForward, type Mode } from "./calibration";
import { packMinutes, type SymbolHistory } from "./history";
import { backtestRequest, BAR_MS, calibrationProblem } from "./params";
import { BacktestSession, type SessionResult } from "./session";
import { aggregate, dailySwings, HOUR_MS, madeUpMinutes, MIN_MS, seeded } from "./testing/market";

// 3 days of training and 1 of test in place of 30 and 7: the same way, ten times less history
vi.mock("@/config/defaults", async (original) => {
  const { DEFAULTS: real } = await original<typeof import("@/config/defaults")>();
  return { DEFAULTS: { ...real, backtest: { ...real.backtest, walkForward: { trainDays: 3, testDays: 1 } } } };
});

const DAY_MS = 24 * HOUR_MS;
const FROM = Date.parse("2026-11-10T00:00:00Z");
const KEYS: ComponentKey[] = ["eff", "act", "setup", "liq", "vol", "flow", "ind"];
const rating = backtestRequest.parse({ symbols: ["AUSDT"], from: FROM, to: FROM + DAY_MS }).rating;

/** Made-up ratings: 7 coins at every 5m open, components at random, and what `chance` makes of them as the odds of a take. */
function madeUp(days: number, chance: (c: Record<ComponentKey, number>, mode: Mode) => number, costR: (c: Record<ComponentKey, number>) => number, over: { listedDays?: number; onProgress?: (part: number) => void } = {}) {
  const random = seeded(7);
  const to = FROM + days * DAY_MS;
  const end = FROM + (over.listedDays ?? days) * DAY_MS;
  const snapshots = new RatingSnapshots(FROM, to);
  for (let coin = 0; coin < 7; coin++) {
    const { add, done } = snapshots.coin(`C${coin}USDT`);
    for (let t = FROM; t < end; t += BAR_MS) {
      const components = Object.fromEntries(KEYS.map((key) => [key, random()])) as Record<ComponentKey, number>;
      const cost = costR(components);
      const of = (mode: Mode) => {
        const outcome = random() < chance(components, mode) ? 1 : -1;
        return { components, outcome, r: outcome - cost };
      };
      add({ t, penalty: 0, turnover: 1, costR: cost, by: { momentum: of("momentum"), meanReversion: of("meanReversion") } });
    }
    done();
  }
  return calibrate({ table: snapshots.table(), params: { from: FROM, to, horizonBars: 12, topN: 3, rating }, onProgress: over.onProgress });
}

test("the weights go onto the grid of 5 points, 100 together, whatever they add up to", () => {
  expect(toGrid(DEFAULTS.rating.weights)).toEqual({ units: [4, 3, 3, 2, 2, 2, 1], cost: 15 });
  const odd = toGrid({ eff: 33, cost: 7, act: 1, setup: 1, liq: 1, vol: 1, flow: 1, ind: 1 });
  expect(odd.units.reduce((a, b) => a + b, 0) * 5 + odd.cost).toBe(100);
  expect(odd.units[0]).toBe(14); // 33 of 46 is 71.7%
});

test("walk-forward: whole windows only, one test after another, and no trade of the training reaches into the test", () => {
  const bars = (days: number) => (days * DAY_MS) / BAR_MS;
  const windows = walkForward({ from: FROM, to: FROM + 5.9 * DAY_MS, horizonBars: 12 });
  expect(windows).toEqual([
    { train: { from: 0, to: bars(3) - 12 }, test: { from: bars(3), to: bars(4) } },
    { train: { from: bars(1), to: bars(4) - 12 }, test: { from: bars(4), to: bars(5) } },
  ]);
  expect(walkForward({ from: FROM, to: FROM + 3.9 * DAY_MS, horizonBars: 12 })).toEqual([]);
  expect(calibrationProblem({ calibrate: true, from: FROM, to: FROM + 3.9 * DAY_MS })).toContain("не меньше 4");
  expect(calibrationProblem({ calibrate: true, from: FROM, to: FROM + 4 * DAY_MS })).toBeNull();
  expect(calibrationProblem({ calibrate: false, from: FROM, to: FROM + DAY_MS })).toBeNull();
});

test("a component that tells takes from stops gets the weight, in the mode where it does, and holds out of sample", () => {
  const parts: number[] = [];
  const c = madeUp(8, ({ flow }, mode) => (mode === "meanReversion" ? 0.15 + 0.7 * flow : 0.5), () => 0.1, { onProgress: (part) => parts.push(part) })!;
  expect(parts).toEqual([...parts].sort((a, b) => a - b));
  expect(parts.at(-1)).toBeCloseTo(1);
  expect(c.directionMode).toBe("meanReversion");
  expect(c.windows).toHaveLength(5);
  expect(c.weights.cost).toBe(15);
  expect(Object.values(c.weights).reduce((a, b) => a + b, 0)).toBe(100);
  expect(c.weights.flow).toBeGreaterThanOrEqual(40);
  for (const key of KEYS) if (key !== "flow") expect(c.weights.flow).toBeGreaterThan(c.weights[key]);
  const [momentum, reversion] = c.modes;
  expect(reversion.fitted.avgR).toBeGreaterThan(reversion.current.avgR + 0.1);
  expect(reversion.fitted.avgR).toBeGreaterThan(reversion.random.avgR + 0.2);
  expect(reversion.fitted.grossR - reversion.fitted.avgR).toBeCloseTo(0.1, 5);
  expect(Math.abs(momentum.fitted.grossR)).toBeLessThan(0.1);
  expect(c.gainR).toBeGreaterThan(0.1);
  expect(c.verdict).toEqual({ monotonic: true, topPositive: true, better: true, overfit: false });
  expect(c.passed).toBe(true);
  expect(c.scale.map((d) => d.decile)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(c.deciles).toHaveLength(10);
  expect(c.deciles.reduce((sum, d) => sum + d.n, 0)).toBe(5 * 288 * 7);
  expect(c.deciles[9].hitRate).toBeGreaterThan(c.deciles[0].hitRate + 0.3);
});

test("nothing is proposed when the last 30 days have no ratings to fit to", () => {
  expect(madeUp(8, () => 0.5, () => 0.1, { listedDays: 4.5 })).toBeNull();
});

test("where only the costs differ the weights learn the costs, and the calibration does not pass", () => {
  const c = madeUp(8, () => 0.5, ({ vol }) => 0.8 - 0.6 * vol)!;
  expect(c.weights.vol).toBe(Math.max(...Object.values(c.weights)));
  expect(c.weights.vol).toBeGreaterThanOrEqual(40);
  const chosen = c.modes.find((m) => m.directionMode === c.directionMode)!;
  expect(chosen.fitted.avgR).toBeGreaterThan(chosen.random.avgR + 0.15);
  expect(Math.abs(chosen.fitted.grossR)).toBeLessThan(0.08);
  expect(c.verdict).toMatchObject({ topPositive: false, better: true });
  expect(c.passed).toBe(false);
});

test("deciles: both columns must grow, the top one must earn beyond its error, and each needs 200 snapshots", () => {
  const rows = (change: (d: BacktestDecile, i: number) => Partial<BacktestDecile> = () => ({})) => Array.from({ length: 10 }, (_, i) => {
    const d = { decile: i + 1, n: 500, hitRate: 0.4 + i / 50, expectancyR: -0.2 + i / 20, seR: 0.05, grossR: 0, grossSeR: 0.05, from: i * 10, to: i * 10 + 9 };
    return { ...d, ...change(d, i) };
  });
  expect(judgeDeciles(rows())).toEqual({ monotonic: true, topPositive: true });
  expect(judgeDeciles(rows((_, i) => (i === 4 ? { hitRate: 0.41 } : {})))).toEqual({ monotonic: false, topPositive: true });
  expect(judgeDeciles(rows((_, i) => (i === 4 ? { expectancyR: -0.19 } : {})))).toEqual({ monotonic: false, topPositive: true });
  expect(judgeDeciles(rows(() => ({ seR: 0.2 })))).toEqual({ monotonic: true, topPositive: false });
  expect(judgeDeciles(rows(() => ({ seR: null })))).toEqual({ monotonic: true, topPositive: false });
  expect(judgeDeciles(rows((_, i) => (i === 2 ? { n: 199 } : {})))).toEqual({ monotonic: false, topPositive: false });
  expect(judgeDeciles([])).toEqual({ monotonic: false, topPositive: false });
});

test("the weights of the run, looked at by the calibration, are its `ratingTop`; the order of the coins changes nothing", () => {
  const days = 6;
  const coins = ["AUSDT", "BUSDT", "CUSDT"];
  const minutesOf = Object.fromEntries(coins.map((symbol, i) => [symbol, madeUpMinutes(FROM - 3 * DAY_MS, (3 + days) * 1440 + 200, i + 2)])) as Record<string, Candle[]>;
  const historyOf = (symbol: string): SymbolHistory => ({
    symbol, from: FROM - 3 * DAY_MS, minutes: packMinutes(minutesOf[symbol]), daily: dailySwings(FROM + days * DAY_MS, 90),
    // B has no OI for a while: its s_flow is not known then
    oi: Array.from({ length: (3 + days) * 288 }, (_, i) => ({ t: FROM - 3 * DAY_MS + i * 5 * MIN_MS, oi: 1000 + 60 * Math.sin(i / 3), oiUsdt: 0 }))
      .filter((_, i) => symbol !== "BUSDT" || i % 1000 < 500),
    ratios: [], hourly: aggregate(minutesOf[symbol], HOUR_MS),
  });
  for (const directionMode of ["auto", "meanReversion"] as const) {
    const params = backtestRequest.parse({
      symbols: coins, from: FROM, to: FROM + days * DAY_MS, events: ["ratingTop"], topN: 1, calibrate: true, rating: { ...rating, directionMode },
    });
    const run = (order: string[]) => {
      let result: SessionResult | null = null;
      const session = new BacktestSession((reply) => { if (reply.type === "result") result = reply.result; });
      session.handle({ type: "params", params });
      session.handle({ type: "benchmark", minutes: packMinutes(minutesOf.AUSDT) });
      for (const symbol of order) session.handle({ type: "symbol", history: historyOf(symbol) });
      session.handle({ type: "finish" });
      return result! as SessionResult;
    };
    const { trades, rating: found } = run(coins);
    const tested = trades.filter((t) => t.entryTs >= FROM + 3 * DAY_MS);
    const mean = (of: (t: (typeof tested)[number]) => number) => tested.reduce((sum, t) => sum + of(t), 0) / tested.length;
    const mode = directionMode === "auto" ? "momentum" : directionMode;
    expect(found!.current).toEqual({ directionMode: mode, weights: rating.weights });
    const { current } = found!.modes.find((m) => m.directionMode === mode)!;
    expect(tested.length).toBeGreaterThan(500);
    expect(current).toMatchObject({
      n: tested.length, hitRate: expect.closeTo(mean((t) => (t.outcome === 1 ? 1 : 0)), 10), avgR: expect.closeTo(mean((t) => t.r), 5),
      grossR: expect.closeTo(mean((t) => t.r + (0.0013 * t.entry) / t.atr), 5),
    });
    expect(run(["CUSDT", "AUSDT", "BUSDT"]).rating).toEqual(found);
  }
});
