// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { useSignalHistory } from "./use-signal-history";

const of = (n: number) => ({ n, avgR: -0.1, seR: 0.02, coins: 3, from: 1, to: 2 });
const answer = (n: number) => Response.json({ impulse5m: of(n), breakout15m: null });
const fetched = vi.fn<(url: string) => Promise<Response>>();
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));

beforeEach(() => { vi.useFakeTimers(); fetched.mockReset(); vi.stubGlobal("fetch", fetched); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test("asks with the trader's fee and kind of Impulse, again when they change or the page is shown again", async () => {
  fetched.mockImplementation(async (url) => answer(url.includes("feeBps=4") ? 4 : 5));
  const { result, rerender } = renderHook((p: { takerFeeBps: number; impulseMode: "move" | "volatility" }) => useSignalHistory(p), { initialProps: { takerFeeBps: 5, impulseMode: "move" } });
  expect(result.current).toBeUndefined();
  await settle();
  expect(fetched.mock.calls[0][0]).toBe("/api/backtest/signals?feeBps=5&impulseMode=move");
  expect(result.current?.impulse5m?.n).toBe(5);

  rerender({ takerFeeBps: 4, impulseMode: "move" });
  expect(result.current).toBeUndefined(); // the numbers of another fee are not shown meanwhile
  await settle();
  expect(result.current?.impulse5m?.n).toBe(4);

  fetched.mockImplementation(async () => answer(40));
  document.dispatchEvent(new Event("visibilitychange"));
  await settle();
  expect(result.current?.impulse5m?.n).toBe(40);
});

test("a failure is «нет данных» and is tried again; numbers already there stay", async () => {
  fetched.mockImplementation(async () => new Response(null, { status: 500 }));
  const { result } = renderHook(() => useSignalHistory({ takerFeeBps: 5, impulseMode: "move" }));
  await settle();
  expect(result.current).toEqual({ impulse5m: null, breakout15m: null });
  fetched.mockImplementation(async () => answer(7));
  await act(() => vi.advanceTimersByTimeAsync(DEFAULTS.backtest.historyRetrySec * 1000));
  expect(result.current?.impulse5m?.n).toBe(7);
  fetched.mockImplementation(async () => new Response(null, { status: 500 }));
  document.dispatchEvent(new Event("visibilitychange"));
  await settle();
  expect(result.current?.impulse5m?.n).toBe(7);
});
