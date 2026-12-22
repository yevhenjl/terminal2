// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HintHub } from "@/lib/hints/hub";
import { defaultSettings } from "@/lib/settings/schema";
import type { Hint, PriceAlert, Settings } from "@/lib/types";
import { AlertBoard } from "./board";

let board: AlertBoard;
let hub: HintHub;
vi.mock("@/lib/stream/use-server-stream", () => ({ useServerStream: () => ({ alerts: board, hints: hub }) }));
const { useAlerts } = await import("./use-alerts");

const alert = (id: string, over: Partial<PriceAlert> = {}): PriceAlert =>
  ({ id, symbol: "BTCUSDT", kind: "cross", trigger: "tick", repeat: false, price: 100, createdTs: 0, active: true, ...over });
const shown: { title: string; click: () => void }[] = [];
class FakeNotification {
  static permission = "granted";
  onclick: (() => void) | null = null;
  constructor(title: string) { shown.push({ title, click: () => this.onclick?.() }); }
  close() {}
}
/** `METHOD body` of every request; `answer` decides what the server says. */
let requests: { method: string; url: string; body: unknown }[];
let answer: (method: string) => Response | Promise<Response>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  localStorage.clear();
  board = new AlertBoard();
  hub = new HintHub();
  shown.length = 0;
  requests = [];
  answer = () => Response.json({ alert: alert("new", { price: 123 }) });
  vi.stubGlobal("Notification", FakeNotification);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    requests.push({ method: init.method!, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return answer(init.method!);
  }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

function setup(over: Partial<Settings["notify"]> = {}) {
  let last: number | null = null;
  const listeners = new Set<() => void>();
  const ticker = {
    snapshot: () => ({ lastPrice: last }) as ReturnType<Parameters<typeof useAlerts>[0]["ticker"]["snapshot"]>,
    subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
  };
  const play = vi.fn();
  const onOpen = vi.fn();
  const hints: Hint[] = [];
  hub.subscribe({ onHint: (hint) => hints.push(hint), onEnded: () => {} });
  const notify = { ...defaultSettings().notify, browser: true, ...over };
  const hook = renderHook(() => useAlerts({ symbol: "BTCUSDT", ticker, notify, player: { play }, clockOffsetMs: 0, onOpen }));
  const trade = (price: number) => act(() => { last = price; for (const fn of listeners) fn(); });
  return { ...hook, trade, play, onOpen, hints };
}

test("a trade of the shown symbol crosses: sound, notification, H27, the line is gone, the server is told once", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const { result, trade, play, onOpen, hints } = setup();
  act(() => board.connected([alert("a"), alert("eth", { symbol: "ETHUSDT" })], []));
  expect(result.current.items.map((a) => a.id)).toEqual(["a"]);
  trade(99);
  trade(100.5);
  expect(result.current.items).toEqual([]);
  expect(play.mock.calls).toEqual([["alert", defaultSettings().notify.volume]]);
  expect(hints).toMatchObject([{ ruleId: "H27", symbol: "BTCUSDT", eventId: "a:0" }]);
  expect(shown.map((n) => n.title)).toEqual(["BTCUSDT ▲"]);
  shown[0].click();
  expect(onOpen).toHaveBeenCalledWith("BTCUSDT");
  await flush();
  expect(requests).toEqual([{ method: "PATCH", url: "/api/alerts", body: { id: "a", fired: { after: 0, level: 100, side: "long", price: 100.5 } } }]);
  // the server's own word of the same firing
  act(() => board.fired({ ts: Date.now(), id: "a:0", side: "long", price: 100.6, alert: alert("a", { active: false, firedTs: Date.now() }) }));
  expect(play).toHaveBeenCalledTimes(1);
  vi.restoreAllMocks();
});

test("another symbol's firing comes from the server; mute and a focused tab keep only the Hint", () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const { play, hints } = setup({ sound: false, favoritesOnly: true });
  act(() => board.fired({ ts: 5, id: "eth:0", side: "short", price: 9, alert: alert("eth", { symbol: "ETHUSDT", active: false, firedTs: 5 }) }));
  expect(hints).toMatchObject([{ ruleId: "H27", symbol: "ETHUSDT" }]);
  expect(play).not.toHaveBeenCalled();
  expect(shown).toEqual([]);
  vi.restoreAllMocks();
});

test("the report is tried again when the server does not answer, not when it refuses", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { trade } = setup();
  answer = () => Promise.reject(new TypeError("offline"));
  act(() => board.set([alert("a"), alert("b", { price: 200 })]));
  trade(99);
  trade(101);
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
  expect(requests).toHaveLength(12);
  answer = () => Response.json({ error: "no such alert" }, { status: 404 });
  trade(201);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(requests).toHaveLength(13);
  vi.restoreAllMocks();
});

test("create, change and remove: at once on the chart, in their order on the server", async () => {
  const { result } = setup();
  act(() => result.current.create(123));
  await flush();
  expect(requests).toEqual([{ method: "POST", url: "/api/alerts", body: { symbol: "BTCUSDT", price: 123, kind: "cross", trigger: "tick", repeat: false } }]);
  expect(result.current.items).toMatchObject([{ id: "new", price: 123 }]);
  answer = () => new Response(null, { status: 204 });
  act(() => { result.current.change("new", { price: 124 }); result.current.change("new", { repeat: true }); });
  expect(result.current.items).toMatchObject([{ price: 124, repeat: true }]);
  act(() => result.current.remove("new"));
  expect(result.current.items).toEqual([]);
  await flush();
  expect(requests.slice(1).map((r) => [r.method, r.body ?? r.url])).toEqual([
    ["PATCH", { id: "new", price: 124 }], ["PATCH", { id: "new", repeat: true }], ["DELETE", "/api/alerts?id=new"],
  ]);
  expect(result.current.error).toBeNull();
});

test("the page's price goes along with a new or moved alert", async () => {
  const { result, trade } = setup();
  trade(105);
  act(() => { result.current.create(102); result.current.change("x", { price: 1 }); });
  await flush();
  expect(requests.map((r) => r.body)).toMatchObject([{ price: 102, seen: 105 }, { id: "x", price: 1, seen: 105 }]);
});

test("two refused changes in a row leave what the server has; the reason stays when a later change is saved", async () => {
  const { result } = setup();
  act(() => board.set([alert("a")]));
  answer = () => Response.json({ error: "database is locked" }, { status: 500 });
  act(() => { result.current.change("a", { price: 90 }); result.current.change("a", { repeat: true }); });
  expect(result.current.items).toMatchObject([{ price: 90, repeat: true }]);
  await flush();
  expect(result.current.items).toEqual([alert("a")]);
  answer = () => Response.json({ alert: alert("a") });
  act(() => result.current.change("a", { kind: "crossUp" }));
  await flush();
  expect(result.current.items).toMatchObject([{ kind: "crossUp", price: 100 }]);
  expect(result.current.error).toBe("database is locked");
});

test("a refused change is taken back and the reason shown for 10 s", async () => {
  const { result } = setup();
  act(() => board.set([alert("a")]));
  answer = () => Response.json({ error: "database is locked" }, { status: 500 });
  act(() => result.current.change("a", { price: 90 }));
  expect(result.current.items[0].price).toBe(90);
  await flush();
  expect(result.current.items[0].price).toBe(100);
  expect(result.current.error).toBe("database is locked");
  act(() => result.current.remove("a"));
  await flush();
  expect(result.current.items).toHaveLength(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(result.current.error).toBeNull();
  // deleted in another tab
  answer = () => Response.json({ error: "no such alert" }, { status: 404 });
  act(() => result.current.change("a", { price: 90 }));
  await flush();
  expect(result.current.items).toEqual([]);
});
