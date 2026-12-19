// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { postFocus, reportFocus } from "./report";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("reports at once and every 20 s, so the 60 s TTL never runs out while the chart is open", async () => {
  const post = vi.fn(async () => {});
  const stop = reportFocus(["BTCUSDT"], post);
  expect(post).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(post).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenLastCalledWith(["BTCUSDT"]);
  stop();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(post).toHaveBeenCalledTimes(2);
});

test("POSTs the symbols with this page's id; a failure is only logged", async () => {
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  await postFocus(["ETHUSDT"], "page-1");
  expect(fetch.mock.calls[0][0]).toBe("/api/focus");
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ symbols: ["ETHUSDT"], clientId: "page-1" });

  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  fetch.mockRejectedValueOnce(new Error("offline"));
  await expect(postFocus(["ETHUSDT"], "page-1")).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});

test("reports again when the tab becomes visible (a hidden tab's timers may be throttled past the TTL)", () => {
  const post = vi.fn(async () => {});
  const stop = reportFocus(["BTCUSDT"], post);
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(post).toHaveBeenCalledTimes(1);
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(post).toHaveBeenCalledTimes(2);
  stop();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(post).toHaveBeenCalledTimes(2);
  visibility.mockRestore();
});
