// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { BookFrame } from "@/lib/book/order-book";
import { defaultSettings } from "@/lib/settings/schema";
import type { Settings } from "@/lib/types";
import { HintHub } from "./hub";
import { makeHint } from "./rules";

const hub = new HintHub();
const signals = { subscribe: () => () => {}, getImpulses: () => [], getBreakouts: () => [] };
vi.mock("@/lib/stream/use-server-stream", () => ({ useServerStream: () => ({ hints: hub, signals }) }));
const socket = { market: "open", listeners: new Set<(message: unknown) => void>(), streams: [] as string[], status: (() => {}) as (route: string, status: string) => void };
vi.mock("@/lib/ws/browser-manager", () => ({
  browserWsManager: () => ({
    subscribe: (_route: string, streams: string[], listener: (message: unknown) => void) => {
      socket.listeners.add(listener);
      socket.streams.push(...streams);
      return () => socket.listeners.delete(listener);
    },
    getStatus: () => socket.market,
    onStatus: (fn: typeof socket.status) => { socket.status = fn; return () => {}; },
  }),
}));
const { useHints } = await import("./use-hints");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

let n = 0;
const push = () => act(() => hub.push([makeHint({ ruleId: "H01", ts: Date.now(), symbol: "BTCUSDT", tf: "15m", eventId: `e${++n}`, payload: { side: "long", level: 1, dist: 0.1 } })]));
function setup(over: Partial<Settings> = {}, clockOffsetMs = 0) {
  const play = vi.fn();
  const onOpen = vi.fn();
  const data = { at: Date.now(), filled: 0, funding: null as number | null };
  const hook = renderHook((settings: Settings) => useHints({ symbol: "BTCUSDT", tf: "5m", settings, player: { play }, clockOffsetMs, lastDataAt: () => data.at, filledBetween: () => data.filled, nextFundingAt: () => data.funding, onOpen }), {
    initialProps: { ...defaultSettings(), ...over },
  });
  return { ...hook, play, onOpen, data };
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

test("a pump at a 4h level (H28) of any coin: sound and a browser notification that opens it; no notification to a page in focus or of a coin that is not a favorite", () => {
  const shown: { title: string; body?: string; onclick?: () => void }[] = [];
  vi.stubGlobal("Notification", class {
    static permission = "granted";
    onclick?: () => void;
    body?: string;
    constructor(public title: string, options: NotificationOptions) { this.body = options.body; shown.push(this); }
    close() {}
  });
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const pump = (symbol: string) => act(() => hub.push([makeHint({
    ruleId: "H28", ts: Date.now(), symbol, tf: "5m", eventId: `p${++n}`, payload: { symbol, level: "PH", tf: "4h", from: 190, to: 190, beyond: 0 },
  })]));
  const { play, onOpen, rerender, unmount } = setup();
  pump("SOLUSDT");
  expect(play).toHaveBeenCalledWith("hintWarning", expect.any(Number));
  expect(shown).toMatchObject([{ title: "SOLUSDT", body: "Памп SOLUSDT дошёл до 4ч PH 190" }]);
  shown[0].onclick!();
  expect(onOpen).toHaveBeenCalledWith("SOLUSDT");
  push(); // other Hints notify nobody
  focus.mockReturnValue(true);
  pump("SOLUSDT");
  focus.mockReturnValue(false);
  play.mockClear();
  rerender({ ...defaultSettings(), favorites: ["ETHUSDT"], notify: { ...defaultSettings().notify, favoritesOnly: true } });
  pump("SOLUSDT");
  expect(shown).toHaveLength(1);
  expect(play).not.toHaveBeenCalled();
  pump("ETHUSDT");
  expect(shown).toHaveLength(2);
  focus.mockRestore();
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

/** A live frame of BTCUSDT's book with nothing in it. */
const frameOf = (over: Partial<BookFrame> = {}): BookFrame => ({
  symbol: "BTCUSDT", status: "live", source: "sum", exchanges: [], step: 1, bins: [], maxUsdt: 0, coverage: [], rpi: false, ts: 0, mid: 1000,
  walls: [], pulled: [], vanished: [], imbalance: [{ pct: 0.5, value: 0, partial: false }], ...over,
});

test("the book rules read the strip's frames; a Wall that trades hit is not pulled", () => {
  const { result, data, unmount } = setup();
  const vanished = [{ side: "bid" as const, from: 995, to: 996, price: 995.5, usdt: 500_000, leftUsdt: 0, wholeAt: 1000, goneAt: 1200, confirmed: true }];
  const second = (frame: BookFrame | null) => act(() => { data.at = Date.now(); result.current.bookFrame(frame); vi.advanceTimersByTime(1000); });
  data.filled = 100;
  second(frameOf({ vanished }));
  expect(result.current.history).toEqual([]);
  data.filled = 0;
  second(frameOf({ vanished, status: "resyncing" }));
  second(frameOf({ vanished, symbol: "ETHUSDT" }));
  second(null);
  socket.market = "reconnecting"; // no trades heard is not «no trades»
  second(frameOf({ vanished }));
  socket.market = "open";
  expect(result.current.history).toEqual([]);
  second(frameOf({ vanished }));
  expect(result.current.history.map((h) => h.ruleId)).toEqual(["H07"]);
  unmount();
});

test("a Wall not yet confirmed that goes counts for its level, but is no H07; back again after 3 pulls it is H29", () => {
  const { result, data, unmount } = setup();
  const second = (frame: BookFrame) => act(() => { data.at = Date.now(); result.current.bookFrame(frame); vi.advanceTimersByTime(1000); });
  second(frameOf({ vanished: [{ side: "bid", from: 995, to: 996, price: 995.5, usdt: 500_000, leftUsdt: 0, wholeAt: 1000, goneAt: 1200, confirmed: false }] }));
  const wall = (pulls: number) => ({
    side: "bid" as const, from: 995, to: 996, price: 995.5, usdt: 500_000, z: 9, firstSeen: 0, ageSec: 6, confirmed: false, distPct: 0.45, distAtr: null, absorbSec: null, pulls,
  });
  second(frameOf({ walls: [wall(2)] }));
  expect(result.current.history).toEqual([]);
  second(frameOf({ walls: [wall(3)] }));
  expect(result.current.history.map((h) => h.ruleId)).toEqual(["H29"]);
  unmount();
});

test("H19 follows `<symbol>@bookTicker` of the chart's symbol, and only while the rule is on", () => {
  socket.streams.length = 0;
  const { result, rerender, data, unmount } = setup();
  expect(socket.streams).toEqual(["btcusdt@bookTicker"]);
  act(() => result.current.tickSize("ETHUSDT", "0.1")); // another symbol's: not this one's
  const quote = (ask: number, seconds: number) => act(() => {
    for (let i = 0; i < seconds; i++) {
      for (const listener of socket.listeners) listener({ e: "bookTicker", s: "BTCUSDT", b: "1000", a: String(ask) });
      data.at = Date.now();
      vi.advanceTimersByTime(1000);
    }
  });
  quote(1000.1, 310);
  quote(1001, 4);
  act(() => socket.status("public", "reconnecting"));
  quote(1001, 4);
  expect(result.current.history).toEqual([]); // the seconds before the gap are not carried over it
  quote(1000.1, 2);
  quote(1001, 4);
  expect(result.current.history).toEqual([]);
  quote(1001, 6); // the first of them still began with the narrow quote
  expect(result.current.history).toEqual([]);
  act(() => result.current.tickSize("BTCUSDT", "0.1"));
  quote(1001, 4);
  expect(result.current.history).toEqual([]);
  quote(1001, 1);
  expect(result.current.history.map((h) => h.ruleId)).toEqual(["H19"]);
  rerender({ ...defaultSettings(), hints: { H19: { enabled: false, sound: false, minSeverity: "info" } } });
  expect(socket.listeners.size).toBe(0);
  unmount();
});

test("the chart rules read the chart in front of the trader, and only while its data is fresh", () => {
  const { result, data, unmount } = setup({}, 300_000);
  const T = Math.floor((Date.now() + 300_000) / 300_000) * 300_000;
  const candle = { t: T, o: 100, h: 106, l: 100, c: 105, v: 1, qv: 100, takerBuyQv: 50, trades: 1, closed: false };
  const chart = { symbol: "BTCUSDT", tf: "5m" as const, candles: [candle], fibZone: [104, 106] as const, levels: null, vwap: null };
  const second = (read: Parameters<typeof result.current.chartReader>[0], age = 0) => act(() => {
    result.current.chartReader(read);
    data.at = Date.now() - age;
    vi.advanceTimersByTime(1000);
  });
  second(() => ({ ...chart, symbol: "ETHUSDT" }));
  second(() => ({ ...chart, tf: "15m" }));
  second(() => null);
  second(null);
  expect(result.current.history).toEqual([]);
  second(() => chart, 10_000);
  expect(result.current.history.map((h) => h.ruleId)).toEqual(["H16"]);
  second(() => chart);
  expect(result.current.history.map((h) => h.ruleId)).toEqual(["H08", "H16"]);
  // the charge is near by the exchange's clock, which runs 5 minutes ahead of ours here
  data.funding = Date.now() + 100_000;
  second(() => chart);
  expect(result.current.history[0].ruleId).toBe("H08");
  data.funding = Date.now() + 400_000;
  second(() => chart);
  expect(result.current.history[0].ruleId).toBe("H18");
  unmount();
  // a reload within the cooldowns says none of it again
  const reloaded = setup({}, 300_000);
  act(() => {
    reloaded.result.current.chartReader(() => chart);
    reloaded.data.at = Date.now();
    vi.advanceTimersByTime(1000);
  });
  expect(reloaded.result.current.history).toEqual([]);
  reloaded.unmount();
});
