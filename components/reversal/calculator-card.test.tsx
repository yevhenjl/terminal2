// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { CalculatorState } from "@/lib/reversal/calculator";
import { calculatorRow } from "@/lib/reversal/calculator";
import type { ManualPlan } from "@/lib/reversal/manual";
import { tradePlan } from "@/lib/reversal/plan";
import { PlanEdits } from "@/lib/reversal/plan-lines";
import { CalculatorCard } from "./calculator-card";

afterEach(cleanup);

const plan = tradePlan({
  side: "short", entry: 105, entryT: 1_797_954_240_000, a: { t: 0, price: 99.9 }, b: { t: 1, price: 106 }, sl: 105.5, atr: 0.6, tickSize: "0.01", spreadBps: 2,
  anchoredVwap: null, sessionVwap: null, poc: null, zones: [], riskUsdt: 10, takerFeeBps: 5,
})!;
const state = (over: Partial<CalculatorState> = {}): CalculatorState => ({
  id: "manual:1", entry: { symbol: "SOLUSDT", price: 105, t: plan.entryT, tickSize: "0.01", spreadBps: 2 }, sl: 105.5,
  market: { candles5m: [], candles1m: [], zones: [] }, ...over,
});
const setup = (s: CalculatorState, result: ManualPlan | null = null) => {
  const props = { edits: new PlanEdits(), depositUsdt: 200, clockOffsetMs: 0, onRetry: vi.fn(), onClose: vi.fn() };
  render(<CalculatorCard view={{ state: s, result, row: result && calculatorRow(s, result) }} {...props} />);
  return props;
};
const step = () => screen.getByTestId("calculator-step").textContent;

test("it says what to do next, or what is missing", () => {
  setup(state({ sl: null, market: "loading" }));
  expect(step()).toBe("Вход 105. Кликните цену стопа: выше входа — шорт, ниже — лонг");
  cleanup();
  setup(state({ market: "loading" }));
  expect(step()).toBe("Считаю тейки…");
  cleanup();
  const { onRetry } = setup(state({ market: "failed" }));
  fireEvent.click(screen.getByTestId("calculator-retry"));
  expect(onRetry).toHaveBeenCalledTimes(1);
  cleanup();
  setup(state());
  expect(step()).toContain("мало 5m истории");
});

test("the numbers of the plan, and where the takes come from", () => {
  const { edits, onClose } = setup(state(), { plan, takes: "leg" });
  expect(screen.getByTestId("calculator-side").textContent).toBe("шорт");
  expect(screen.getByTestId("plan-entry").textContent).toBe("105 · SL 105.5");
  expect(screen.getByTestId("plan-rr").textContent).toBe("1.83 / 2.94 / 4.05");
  expect(screen.getByTestId("plan-leverage").textContent).toBe("от ×9"); // 10 / 0.647 · 105 = 1623 USDT
  expect(screen.queryByTestId("plan-limit")).toBeNull();
  expect(screen.getByTestId("calculator-takes").textContent).toBe("Тейки по колену 99.9 → 106");

  // a dragged stop counts at once, and the button takes it back
  act(() => edits.set("manual:1", { sl: 106, tp: plan.tp }));
  expect(screen.getByTestId("plan-entry").textContent).toBe("105 · SL 106");
  fireEvent.click(screen.getByTestId("plan-reset"));
  expect(screen.getByTestId("plan-entry").textContent).toBe("105 · SL 105.5");
  fireEvent.click(screen.getByTestId("calculator-close"));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("takes in R, and what could not be loaded", () => {
  setup(state({ market: { candles5m: [], candles1m: null, zones: null } }), { plan, takes: "r" });
  expect(screen.getByTestId("calculator-takes").textContent)
    .toBe("Тейки 1R / 2R / 3R, но не дальше сильной зоны: колена против сделки нет. Без VWAP и POC и зон старшего ТФ: данные не загрузились");
});
