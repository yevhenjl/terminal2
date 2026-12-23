import { expect, test, vi } from "vitest";
import type { HtfTF, TF } from "@/lib/types";
import { calculatorPlan, calculatorRow, PositionCalculator, type CalculatorEntry, type CalculatorMarket, type LoadKlines } from "./calculator";
import { PlanEdits } from "./plan-lines";
import { candlesAt, MIN, PUMP_AT } from "./testing/pump-fade";

const ENTRY: CalculatorEntry = { symbol: "XUSDT", price: 104.8, t: PUMP_AT + 25 * MIN, tickSize: "0.01", spreadBps: 2 };
const RISK = { riskUsdt: 10, takerFeeBps: 5 };
const MINUTES: Partial<Record<TF | HtfTF, number>> = { "1m": 1, "5m": 5 };

/** Like `/api/klines` half an hour after the entry: the candles that opened by `endTime`, all of them closed since. */
const klines: LoadKlines = async (_symbol, tf, limit, _signal, endTime) => {
  const step = MINUTES[tf];
  if (!step) return [];
  return candlesAt(ENTRY.t + 30 * MIN, step, Math.min(limit, 200) + 30).closed.filter((k) => k.t <= endTime);
};
const setup = (load: LoadKlines = klines) => {
  const edits = new PlanEdits();
  const loader = vi.fn(load);
  return { edits, loader, calculator: new PositionCalculator(loader, edits) };
};
const loaded = (calculator: PositionCalculator) => vi.waitFor(() => { if (calculator.get()?.market === "loading") throw new Error("loading"); });

test("entry, then stop, then the plan; the candles are asked for up to the entry only", async () => {
  const { calculator, loader } = setup();
  expect(calculator.get()).toBeNull();
  calculator.setStop(106); // a click with no entry
  expect(calculator.get()).toBeNull();

  calculator.start(ENTRY);
  expect(calculator.get()).toMatchObject({ sl: null, market: "loading" });
  expect(loader.mock.calls.map(([symbol, tf, , , endTime]) => [symbol, tf, endTime])).toEqual(["5m", "1m", "1d"].map((tf) => ["XUSDT", tf, ENTRY.t - 1]));
  calculator.setStop(104.8); // on the entry itself: neither long nor short
  expect(calculator.get()!.sl).toBeNull();
  calculator.setStop(106.17);
  expect(calculatorPlan(calculator.get()!, RISK)).toBeNull();
  await loaded(calculator);

  const result = calculatorPlan(calculator.get()!, RISK)!;
  expect(result.plan).toMatchObject({ side: "short", entry: 104.8, sl: 106.17, entryT: ENTRY.t, riskUsdt: 10 });
  expect(calculatorRow(calculator.get()!, result)).toMatchObject({ symbol: "XUSDT", state: "trigger", level: null, manual: true });
  // the risk and the fee are the settings of now
  expect(calculatorPlan(calculator.get()!, { riskUsdt: 20, takerFeeBps: 5 })!.plan.sizeQty).toBeCloseTo(2 * result.plan.sizeQty, 9);
});

test("a candle that was still forming at the entry is not a closed one", async () => {
  const { calculator } = setup();
  calculator.start({ ...ENTRY, t: ENTRY.t + 2 * MIN });
  await loaded(calculator);
  const market = calculator.get()!.market as CalculatorMarket;
  expect(market.candles5m.slice(-2).map((k) => [k.t - ENTRY.t, k.closed])).toEqual([[-5 * MIN, true], [0, false]]);
});

test("a new entry and Esc drop the old plan, its dragged lines and its request", async () => {
  const { calculator, edits, loader } = setup();
  calculator.start(ENTRY);
  const first = calculator.get()!.id;
  edits.set(first, { sl: 105, tp: [104, 103, 102] });
  calculator.start({ ...ENTRY, price: 105 });
  expect(calculator.get()).toMatchObject({ entry: { price: 105 }, sl: null });
  expect(calculator.get()!.id).not.toBe(first);
  expect(edits.get(first)).toBeNull();
  expect(loader.mock.calls[0][3].aborted).toBe(true);
  calculator.cancel();
  await Promise.resolve();
  expect(calculator.get()).toBeNull();
  expect(loader.mock.calls[3][3].aborted).toBe(true);
});

test("without the 5m candles there is no plan until a retry; without the others there is", async () => {
  let failing: string[] = ["5m"];
  const { calculator } = setup((symbol, tf, ...rest) => (failing.includes(tf) ? Promise.reject(new Error("429")) : klines(symbol, tf, ...rest)));
  calculator.start(ENTRY);
  calculator.setStop(106.17);
  await loaded(calculator);
  expect(calculator.get()!.market).toBe("failed");
  expect(calculatorPlan(calculator.get()!, RISK)).toBeNull();
  failing = ["1m", "1d"];
  calculator.retry();
  await loaded(calculator);
  expect(calculator.get()!.market).toMatchObject({ candles1m: null, zones: null });
  expect(calculatorPlan(calculator.get()!, RISK)!.plan.sl).toBe(106.17);
});
