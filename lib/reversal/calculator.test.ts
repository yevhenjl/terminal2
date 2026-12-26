import { expect, test, vi } from "vitest";
import type { HtfTF, TF } from "@/lib/types";
import { klinesQuery } from "@/lib/exchange/binance/klines";
import { calculatorPlan, calculatorRow, entryTime, PositionCalculator, type CalculatorEntry, type CalculatorMarket, type LoadKlines } from "./calculator";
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

test("an entry on an old candle reads what was known then, also in the middle of a 5m candle", async () => {
  const market = async (t: number, now: number) => {
    const { calculator } = setup(async (_symbol, tf, limit, _signal, endTime) => {
      const step = MINUTES[tf];
      if (!step) return [];
      // the exchange as of `now`: the candles that opened by `endTime`, with all that has come into them since
      const { closed, forming } = candlesAt(now, step, Math.min(limit, 200) + 60);
      return [...closed, ...(forming ? [forming] : [])].filter((k) => k.t <= endTime).slice(-200);
    });
    calculator.start({ ...ENTRY, price: 103, t });
    calculator.setStop(107);
    await loaded(calculator);
    return { market: calculator.get()!.market as CalculatorMarket, plan: calculatorPlan(calculator.get()!, RISK)?.plan };
  };
  for (let minute = 5; minute <= 24; minute++) {
    const t = PUMP_AT + minute * MIN;
    const [then, later] = [await market(t, t), await market(t, t + 60 * MIN)];
    expect(later.plan).toEqual(then.plan);
    expect(then.plan).toBeDefined();
    // the 5m candle made of its minutes is the one the exchange had
    const { closed, forming } = candlesAt(t, 5, 1);
    expect(later.market.candles5m.at(-1)).toMatchObject({ t: (forming ?? closed[0]).t, h: (forming ?? closed[0]).h, l: (forming ?? closed[0]).l, closed: !forming });
  }
  // now, half a minute into a candle: the forming minute counts; an hour later that minute is whole and does not
  const t = PUMP_AT + 7.5 * MIN;
  expect((await market(t, t)).market.candles1m!.at(-1)).toMatchObject({ t: PUMP_AT + 7 * MIN, closed: false });
  expect((await market(t, t + 60 * MIN)).market.candles1m!.at(-1)!.t).toBe(PUMP_AT + 6 * MIN);
});

test("the time of the entry: the close of its candle, or now; `/api/klines` takes it whatever the clock offset", () => {
  expect(entryTime(PUMP_AT, 5 * MIN, PUMP_AT + 60 * MIN)).toBe(PUMP_AT + 5 * MIN);
  expect(entryTime(PUMP_AT, 5 * MIN, PUMP_AT - 200)).toBe(PUMP_AT + 1); // our clock is behind
  const now = entryTime(PUMP_AT, 5 * MIN, PUMP_AT + 90_000.5);
  expect(now).toBe(PUMP_AT + 90_000);
  expect(klinesQuery.safeParse({ symbol: "XUSDT", tf: "5m", limit: "300", endTime: String(now - 1) }).success).toBe(true);
});

test("the real tickSize takes the place of the one the entry was made with", () => {
  const { calculator } = setup();
  calculator.start({ ...ENTRY, price: 104.80371234, tickSize: "0.00000001" });
  calculator.setStop(106.17288888);
  calculator.setTickSize("YUSDT", "0.1");
  calculator.setTickSize("XUSDT", "0.01");
  expect(calculator.get()).toMatchObject({ entry: { price: 104.8, tickSize: "0.01" }, sl: 106.17 });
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

test("the way out goes from the settings into the plan", async () => {
  const { calculator } = setup();
  calculator.start(ENTRY);
  calculator.setStop(106.17);
  await loaded(calculator);
  expect(calculatorPlan(calculator.get()!, { ...RISK, exitMode: "single" })).toMatchObject({ takes: "single", plan: { exit: "single" } });
});
