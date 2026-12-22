// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { defaultSettings } from "@/lib/settings/schema";
import type { Settings } from "@/lib/types";
import { HintHub } from "./hub";
import { makeHint } from "./rules";

const hub = new HintHub();
const signals = { subscribe: () => () => {}, getImpulses: () => [], getBreakouts: () => [] };
vi.mock("@/lib/stream/use-server-stream", () => ({ useServerStream: () => ({ hints: hub, signals }) }));
const { useHints } = await import("./use-hints");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

let n = 0;
const push = () => act(() => hub.push([makeHint({ ruleId: "H01", ts: Date.now(), symbol: "BTCUSDT", tf: "15m", eventId: `e${++n}`, payload: { side: "long", level: 1, dist: 0.1 } })]));
function setup(over: Partial<Settings> = {}) {
  const play = vi.fn();
  const data = { at: Date.now() };
  const hook = renderHook((settings: Settings) => useHints({ symbol: "BTCUSDT", tf: "5m", settings, player: { play }, clockOffsetMs: 0, lastDataAt: () => data.at }), {
    initialProps: { ...defaultSettings(), ...over },
  });
  return { ...hook, play, data };
}

test("a new Hint sounds by its severity at the common volume; its own switch, `M` and `H` silence it", () => {
  const { result, rerender, play, unmount } = setup();
  push();
  expect(play.mock.calls).toEqual([["hintWarning", defaultSettings().notify.volume]]);
  rerender({ ...defaultSettings(), hints: { H01: { enabled: true, sound: false, minSeverity: "info" } } });
  push();
  rerender({ ...defaultSettings(), notify: { ...defaultSettings().notify, sound: false } });
  push();
  rerender(defaultSettings());
  act(() => result.current.toggleHidden());
  push();
  expect(play).toHaveBeenCalledTimes(1);
  expect(result.current.history).toHaveLength(4);
  unmount();
});

test("H16 comes within half a second of the data going stale, sounds, is sent to the server, and leaves when data is back", async () => {
  const { result, play, data, unmount } = setup();
  // the worst phase for a one-second tick: the data stops just after one
  act(() => vi.advanceTimersByTime(2050));
  data.at = Date.now();
  act(() => vi.advanceTimersByTime(5000));
  expect(result.current.toasts).toEqual([]);
  await act(() => vi.advanceTimersByTimeAsync(300));
  expect(result.current.toasts.map((h) => h.ruleId)).toEqual(["H16"]);
  expect(play).toHaveBeenCalledWith("hintCritical", expect.any(Number));
  expect(fetch).toHaveBeenCalledWith("/api/hints", expect.objectContaining({ method: "POST" }));
  data.at = Date.now();
  act(() => vi.advanceTimersByTime(1000));
  expect(result.current.toasts).toEqual([]);
  unmount();
});

test("a critical Hint of a server rule leaves when the server says its condition is over, or the stream breaks", () => {
  const { result, unmount } = setup();
  const cascade = (ts: number) => makeHint({ ruleId: "H11", ts, symbol: "BTCUSDT", tf: "1m", payload: { liquidated: "long", usdt: 250_000 } });
  const [first, second] = [cascade(1000), cascade(2000)];
  act(() => hub.push([first]));
  expect(result.current.toasts).toEqual([first]);
  act(() => hub.push([second], [first.id]));
  expect(result.current.toasts).toEqual([second]);
  act(() => hub.disconnected());
  expect(result.current.toasts).toEqual([]);
  expect(result.current.history).toHaveLength(2);
  // a derived one stays: the page itself sees when its Signal is over
  act(() => hub.push([makeHint({ ruleId: "H05", ts: 3000, symbol: "BTCUSDT", tf: "5m", eventId: "i1", payload: { side: "long", pct: 6 } })]));
  act(() => hub.disconnected());
  expect(result.current.toasts.map((h) => h.ruleId)).toEqual(["H05"]);
  unmount();
});
