import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Hint, TF } from "@/lib/types";
import { BookWatch } from "./book-watch";
import { ClientHintRunner } from "./client-runner";
import type { RaisedAt } from "./engine";
import { HintOutbox } from "./outbox";
import { makeHint } from "./rules";

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_000); });
afterEach(() => vi.useRealTimers());

function setup() {
  const s = { chart: { symbol: "BTCUSDT", tf: "5m" as TF }, dataAt: Date.now(), on: true, raised: [] as Hint[], ended: [] as Hint[] };
  const context = vi.fn(() => ({ nowMs: Date.now(), chart: null, nextFundingAt: null, dataAgeMs: Date.now() - s.dataAt, bookLostMs: null, walls: [], pulledWalls: [], repeatedWalls: [], imbalance: null, spread: null, chopThreshold: 61.8 }));
  const runner = new ClientHintRunner({
    chart: () => s.chart, context, now: () => Date.now() + 500, enabled: () => s.on,
    onRaised: (h) => s.raised.push(...h), onEnded: (h) => s.ended.push(...h),
  });
  return { s, runner, context };
}

test("H16 comes within 6 s of the last data, once, and ends when the data is back", () => {
  const { s, runner } = setup();
  const at = Date.now();
  runner.start();
  vi.advanceTimersByTime(5000);
  expect(s.raised).toEqual([]);
  vi.advanceTimersByTime(1000);
  expect(s.raised).toMatchObject([{ ruleId: "H16", symbol: "BTCUSDT", tf: "5m", ts: at + 6500, severity: "critical" }]);
  vi.advanceTimersByTime(60_000);
  expect(s.raised).toHaveLength(1);
  s.dataAt = Date.now();
  vi.advanceTimersByTime(1000);
  expect(s.ended).toEqual(s.raised);
  runner.stop();
});

test("rules are evaluated once a second and at once on request, but not before the start", () => {
  const { runner, context } = setup();
  runner.evaluate();
  expect(context).not.toHaveBeenCalled();
  runner.start();
  vi.advanceTimersByTime(3000);
  expect(context).toHaveBeenCalledTimes(3);
  runner.evaluate();
  expect(context).toHaveBeenCalledTimes(4);
  runner.stop();
  vi.advanceTimersByTime(3000);
  expect(context).toHaveBeenCalledTimes(4);
});

test("another chart ends the old one's Hints and starts its own", () => {
  const { s, runner } = setup();
  runner.start();
  vi.advanceTimersByTime(6000);
  s.chart = { symbol: "ETHUSDT", tf: "5m" };
  vi.advanceTimersByTime(1000);
  expect(s.ended.map((h) => h.symbol)).toEqual(["BTCUSDT"]);
  expect(s.raised.map((h) => h.symbol)).toEqual(["BTCUSDT", "ETHUSDT"]);
  runner.stop();
});

test("a reload of the page does not repeat what was just said", () => {
  let stored: RaisedAt[] = [];
  const memory = { read: () => stored, write: (raised: RaisedAt[]) => { stored = raised; } };
  const rule = { id: "H18" as const, severity: "info" as const, scope: "client" as const, cooldownSec: 60, evaluate: () => ({ min: 1 }) };
  const open = () => {
    const raised: Hint[] = [];
    const runner = new ClientHintRunner({
      chart: () => ({ symbol: "BTCUSDT", tf: "5m" }), context: setup().context, now: () => Date.now(), enabled: () => true,
      onRaised: (h) => raised.push(...h), onEnded: () => {}, memory, rules: [rule],
    });
    runner.start();
    return { raised, runner };
  };
  const first = open();
  vi.advanceTimersByTime(2000);
  expect(first.raised).toHaveLength(1);
  first.runner.stop();
  const second = open();
  vi.advanceTimersByTime(58_000);
  expect(second.raised).toEqual([]);
  vi.advanceTimersByTime(1000);
  expect(second.raised).toHaveLength(1);
  second.runner.stop();
  expect(stored).toEqual([{ key: "H18|BTCUSDT|5m", level: "", at: second.raised[0].ts }]);
});

test("BookWatch: only a book that was live counts as lost; a switch or a hidden strip starts over", () => {
  const watch = new BookWatch();
  watch.update("BTC|bybit", "loading", 0);
  expect(watch.lostMs(9000)).toBeNull();
  watch.update("BTC|bybit", "live", 1000);
  watch.update("BTC|bybit", "resyncing", 2000);
  watch.update("BTC|bybit", "loading", 2500); // still the same loss
  expect(watch.lostMs(4500)).toBe(2500);
  watch.update("BTC|bybit", "live", 5000);
  expect(watch.lostMs(6000)).toBeNull();
  watch.update("BTC|bybit", "resyncing", 7000);
  watch.update("ETH|bybit", "loading", 7100);
  expect(watch.lostMs(9000)).toBeNull();
  watch.update(null, "idle", 9100);
  expect(watch.lostMs(9900)).toBeNull();
});

test("the outbox keeps what could not be sent and sends it when the server is back, once", async () => {
  const h = (ts: number) => makeHint({ ruleId: "H16", ts, symbol: "BTCUSDT", tf: "5m", payload: { reason: "ws" } });
  const sent: number[][] = [];
  let online = false;
  const post = vi.fn(async (hints: Hint[]) => {
    if (!online) throw new TypeError("Failed to fetch");
    sent.push(hints.map((x) => x.ts));
  });
  const outbox = new HintOutbox(post);
  outbox.add([h(1)]);
  await vi.advanceTimersByTimeAsync(1000);
  outbox.add([h(2)]);
  await vi.advanceTimersByTimeAsync(9000);
  expect(sent).toEqual([]);
  online = true;
  await vi.advanceTimersByTimeAsync(5000);
  expect(sent).toEqual([[1, 2]]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sent).toHaveLength(1);
});
