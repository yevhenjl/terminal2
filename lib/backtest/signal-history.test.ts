import { expect, test } from "vitest";
import type { BacktestParams } from "@/lib/types";
import { backtestRequest } from "./params";
import { signalHistories, type SignalRun } from "./signal-history";

const NOW = { takerFeeBps: 5, impulseMode: "move" as const };
const FROM = 1.0002e12, TO = 1.001e12; // whole 5m candles
const of = (n: number, avgR = -0.1) => ({ n, avgR, seR: 0.02 });
const run = (impulse: SignalRun["impulse5m"], breakout: SignalRun["breakout15m"], over: Partial<BacktestParams> = {}): SignalRun =>
  ({ params: { ...backtestRequest.parse({ symbols: ["AUSDT"], from: FROM, to: TO }), ...over }, coins: 3, impulse5m: impulse, breakout15m: breakout });
const sizes = (runs: SignalRun[], now: Parameters<typeof signalHistories>[1] = NOW) => {
  const { impulse5m, breakout15m } = signalHistories(runs, now);
  return [impulse5m?.n ?? null, breakout15m?.n ?? null];
};

test("the numbers of the latest run, with its coins and period; none without a run", () => {
  expect(signalHistories([], NOW)).toEqual({ impulse5m: null, breakout15m: null });
  const params = run(null, null).params;
  expect(signalHistories([run(of(300, -0.15), null), run(of(900), of(400))], NOW)).toEqual({
    impulse5m: { n: 300, avgR: -0.15, seR: 0.02, coins: 3, from: params.from, to: params.to },
    breakout15m: { n: 400, avgR: -0.1, seR: 0.02, coins: 3, from: params.from, to: params.to },
  });
});

test("only the standard trade counts: other barriers, entry or costs could be picked for their result", () => {
  const others: Partial<BacktestParams>[] = [{ kTp: 2 }, { kSl: 0.75 }, { horizonBars: 24 }, { execution: "makerEntry" }, { feeBps: 4 }, { slippageBps: 0 }];
  for (const over of others) expect([over, sizes([run(of(900), of(900), over)])]).toEqual([over, [null, null]]);
  expect(sizes([run(of(900), of(900), { feeBps: 4 }), run(of(300), of(300))])).toEqual([300, 300]);
  expect(sizes([run(of(900), of(900), { feeBps: 4 })], { ...NOW, takerFeeBps: 4 })).toEqual([900, 900]);
});

test("the kind of Impulse matters to the Impulse only", () => {
  expect(sizes([run(of(900), of(900), { impulseMode: "volatility" })])).toEqual([null, 900]);
});

test("a look at one coin does not take the place of a large run, but is better than nothing", () => {
  expect(sizes([run(of(12), of(250)), run(of(9), of(9)), run(of(200), of(400))])).toEqual([200, 250]);
  expect(sizes([run(of(0), of(12)), run(of(9), of(8))])).toEqual([9, 12]);
});
