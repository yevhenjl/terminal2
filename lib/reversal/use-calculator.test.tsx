// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PlanEdits } from "./plan-lines";
import { candlesAt, MIN, PUMP_AT } from "./testing/pump-fade";
import { useCalculator } from "./use-calculator";

vi.mock("@/lib/chart/api-client", () => ({
  fetchKlines: async (_symbol: string, tf: string, limit: number) => (tf === "1d" ? [] : candlesAt(PUMP_AT + 25 * MIN, tf === "5m" ? 5 : 1, limit).closed),
}));
afterEach(cleanup);

test("levels dragged for one way out do not go over to the other", async () => {
  const edits = new PlanEdits();
  const { result, rerender } = renderHook(
    ({ exitMode }: { exitMode: "single" | "split" }) => useCalculator({ symbol: "XUSDT", edits, riskUsdt: 10, takerFeeBps: 5, exitMode }),
    { initialProps: { exitMode: "split" } },
  );
  act(() => {
    result.current.calculator.start({ symbol: "XUSDT", price: 104.8, t: PUMP_AT + 25 * MIN, tickSize: "0.01", spreadBps: 2 });
    result.current.calculator.setStop(106.17);
  });
  await waitFor(() => expect(result.current.view?.result).toBeTruthy());
  const { id } = result.current.view!.state;
  act(() => edits.set(id, { sl: 106.5, tp: [103, 102, 101] }));
  rerender({ exitMode: "single" });
  expect(edits.get(id)).toBeNull();
  expect(result.current.view!.row!.plan!.exit).toBe("single");
});
