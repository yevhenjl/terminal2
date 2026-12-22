// @vitest-environment jsdom
import { beforeEach, expect, test } from "vitest";
import { ServerStream } from "@/lib/stream/server-stream";
import type { PriceAlert } from "@/lib/types";
import { AlertBoard } from "./board";
import type { AlertFiring } from "./events";
import { TickWatch } from "./tick-watch";

const alert = (id: string, over: Partial<PriceAlert> = {}): PriceAlert =>
  ({ id, symbol: "BTCUSDT", kind: "cross", trigger: "tick", repeat: false, price: 100, createdTs: 0, active: true, ...over });
const firing = (id: string, ts: number, over: Partial<PriceAlert> = {}): AlertFiring =>
  ({ ts, id: `${id}:0`, side: "long", price: 101, alert: alert(id, { active: false, firedTs: ts, ...over }) });
function setup() {
  const board = new AlertBoard();
  const told: string[][] = [];
  board.onFired((firings) => told.push(firings.map((f) => f.id)));
  return { board, told, ids: () => board.get().map((a) => a.id) };
}
beforeEach(() => localStorage.clear());

test("a firing seen by the page and told by the server is one; a one-shot alert is over, a repeating one stays", () => {
  const { board, told, ids } = setup();
  board.connected([alert("a"), alert("r", { repeat: true })], []);
  board.firedHere([firing("a", 10)]);
  expect(ids()).toEqual(["r"]);
  board.fired(firing("a", 11));
  board.fired(firing("r", 12, { repeat: true, active: true }));
  expect(told).toEqual([["a:0"], ["r:0"]]);
  expect(board.get()).toMatchObject([{ id: "r", firedTs: 12 }]);
});

test("what fired while the page was closed is told once when it opens, not again after a reload", () => {
  const first = setup();
  first.board.connected([], [firing("a", 10)]);
  expect(first.told).toEqual([["a:0"]]);
  const reloaded = setup();
  reloaded.board.connected([], [firing("a", 10), firing("b", 20), firing("c", 30)]);
  expect(reloaded.told).toEqual([["b:0", "c:0"]]);
  reloaded.board.connected([], [firing("b", 20), firing("c", 30)]); // the stream came back
  expect(reloaded.told).toHaveLength(1);
});

test("several firings of one moment: the ones a broken stream left out are told, those told are not repeated", () => {
  const { board, told } = setup();
  board.connected([alert("a"), alert("b")], []);
  board.fired(firing("a", 10));
  board.connected([], [firing("a", 10), firing("b", 10)]);
  expect(told).toEqual([["a:0"], ["b:0"]]);
  const reloaded = setup();
  reloaded.board.connected([], [firing("a", 10), firing("b", 10)]);
  expect(reloaded.told).toEqual([]);
});

test("the server never heard of a firing: the next one, which it gives the same id, is told under its own", () => {
  const { board, told, ids } = setup();
  board.connected([alert("a")], []);
  board.firedHere([firing("a", 1000)]);
  board.connected([alert("a")], []); // the report was lost, the alert is still armed
  expect(ids()).toEqual(["a"]);
  const later = 1000 + 3 * 3_600_000;
  board.fired(firing("a", later));
  board.connected([], [firing("a", later)]);
  expect(told).toEqual([["a:0"], [`a:0:${later}`]]);
});

test("changes on their way stay on top of the server's list, and go when refused", () => {
  const { board } = setup();
  board.connected([alert("a"), alert("b")], []);
  const moved = board.edit("a", { price: 90 });
  const removed = board.edit("b", null);
  board.set([alert("a"), alert("b")]); // another tab's change
  expect(board.get()).toMatchObject([{ id: "a", price: 90 }]);
  board.fired(firing("b", 5));
  removed(false);
  moved(true);
  expect(board.get()).toMatchObject([{ id: "a", price: 90 }]);
});

test("a late answer to a new alert does not bring it back once it is over", () => {
  const { board, ids } = setup();
  board.created(alert("a"));
  expect(ids()).toEqual(["a"]);
  board.set([alert("a"), alert("b")]);
  board.fired(firing("b", 5));
  board.created(alert("b"));
  expect(ids()).toEqual(["a"]);
});

test("the stream's events reach the board", () => {
  const listeners = new Map<string, (message: { data: string }) => void>();
  class FakeEventSource {
    addEventListener(name: string, listener: (message: { data: string }) => void) { listeners.set(name, listener); }
    close() {}
  }
  Object.assign(globalThis, { EventSource: FakeEventSource });
  const stream = new ServerStream();
  const told: string[] = [];
  stream.alerts.onFired((firings) => told.push(...firings.map((f) => f.id)));
  const release = stream.retain();
  const send = (name: string, data: unknown) => listeners.get(name)!({ data: JSON.stringify(data) });
  send("alerts", { ts: 1, alerts: [alert("a"), alert("b")] });
  send("alert", firing("a", 5));
  expect(stream.alerts.get().map((a) => a.id)).toEqual(["b"]);
  expect(told).toEqual(["a:0"]);
  release();
  Reflect.deleteProperty(globalThis, "EventSource");
});

test("the page's own check: each trade, tick alerts only, a moved line does not fire by itself", () => {
  const watch = new TickWatch();
  const ids = (alerts: PriceAlert[], price: number, at = 0) => watch.step(alerts, price, at).map((f) => f.id);
  const a = alert("a");
  const close = alert("c", { trigger: "close", tf: "5m" });
  expect(ids([a, close], 99)).toEqual([]);
  expect(ids([{ ...a, price: 98 }], 99)).toEqual([]);
  expect(ids([{ ...a, price: 98 }], 97.9)).toEqual(["a:0"]);
  const r = alert("r", { repeat: true });
  ids([r], 99);
  const [first] = watch.step([r], 101, 1000);
  expect(first.alert).toMatchObject({ active: true, firedTs: 1000 });
  expect(ids([first.alert], 99, 2000)).toEqual([]);
  expect(ids([first.alert], 101, 301_000)).toEqual(["r:1000"]);
});
