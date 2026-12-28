import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ReversalRow } from "@/lib/reversal/events";
import type { Hint } from "@/lib/types";
import { HintCenter } from "./center";
import { makeHint, type HintInput } from "./rules";

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_000); });
afterEach(() => vi.useRealTimers());

let n = 0;
const hint = (over: Partial<HintInput> = {}): Hint =>
  makeHint({ ruleId: "H01", ts: Date.now(), symbol: "BTCUSDT", tf: "15m", eventId: `e${++n}`, payload: { side: "long", level: 1, dist: 0.1 }, ...over });
function setup() {
  const center = new HintCenter();
  center.setSymbol("BTCUSDT");
  const sounds: string[] = [];
  center.onNew((h) => sounds.push(h.id));
  const toasts = () => center.get().toasts;
  return { center, sounds, toasts };
}

test("cards leave on their own: info after 15 s, warning after 30 s, critical stays until clicked; the history keeps them", () => {
  const { center, toasts } = setup();
  const [info, warning, critical] = [hint({ severity: "info" }), hint(), hint({ ruleId: "H16", eventId: undefined })];
  for (const h of [info, warning, critical]) center.add(h);
  expect(toasts()).toEqual([critical, warning, info]);
  vi.advanceTimersByTime(14_999);
  expect(toasts()).toHaveLength(3);
  vi.advanceTimersByTime(1);
  expect(toasts()).toEqual([critical, warning]);
  vi.advanceTimersByTime(15_000);
  expect(toasts()).toEqual([critical]);
  vi.advanceTimersByTime(3_600_000);
  expect(toasts()).toEqual([critical]);
  center.dismiss(critical.id);
  expect(toasts()).toEqual([]);
  expect(center.get().history).toEqual([critical, warning, info]);
});

test("at most three cards, the newest ones; a critical one that was pushed out comes back", () => {
  const { center, toasts } = setup();
  const critical = hint({ ruleId: "H16", eventId: undefined });
  const later = [hint(), hint(), hint()];
  for (const h of [critical, ...later]) center.add(h);
  expect(toasts()).toEqual([...later].reverse());
  vi.advanceTimersByTime(30_000);
  expect(toasts()).toEqual([critical]);
});

test("the same Hint twice is one card, one sound and one line", () => {
  const { center, sounds } = setup();
  const h = hint();
  center.add(h);
  center.add({ ...h });
  expect(center.get().history).toHaveLength(1);
  expect(sounds).toEqual([h.id]);
});

test("`H`: no cards and no sound, the history goes on; shown again, a card still in time is back", () => {
  const { center, toasts, sounds } = setup();
  center.setHidden(true);
  const h = hint();
  center.add(h);
  expect(center.get()).toEqual({ toasts: [], history: [h], hidden: true });
  expect(sounds).toEqual([]);
  vi.advanceTimersByTime(10_000);
  center.setHidden(false);
  expect(toasts()).toEqual([h]);
});

test("Hints of another symbol wait, silent, until its chart is opened", () => {
  const { center, toasts, sounds } = setup();
  const eth = hint({ symbol: "ETHUSDT" });
  center.add(eth);
  expect(center.get().history).toEqual([]);
  vi.advanceTimersByTime(10_000);
  const btc = hint();
  center.add(btc);
  center.setSymbol("ETHUSDT");
  expect(toasts()).toEqual([eth]); // the other symbol's card is not on this chart
  expect(center.get().history).toEqual([btc, eth]);
  expect(sounds).toEqual([btc.id]);
  vi.advanceTimersByTime(20_000);
  expect(toasts()).toEqual([]);
});

test("a rule that is off shows nothing; below its least severity a Hint only goes to the history", () => {
  const { center, sounds } = setup();
  center.configure({ H01: { enabled: false, sound: true, minSeverity: "info" }, H04: { enabled: true, sound: true, minSeverity: "critical" } });
  center.add(hint());
  const quiet = hint({ ruleId: "H04" });
  center.add(quiet);
  expect(center.get()).toMatchObject({ toasts: [], history: [quiet] });
  expect(sounds).toEqual([]);
});

test("a critical card goes when its condition is over, a warning one runs out on its own", () => {
  const { center, toasts } = setup();
  const h16 = hint({ ruleId: "H16", eventId: undefined });
  const h24 = hint({ ruleId: "H24", eventId: "r1:trigger" });
  const h01 = hint({ eventId: "b1:preparing" });
  for (const h of [h16, h24, h01]) center.add(h);
  const row = { id: "r1", state: "trigger" } as ReversalRow;
  center.syncSignals([], [], [row]);
  expect(toasts()).toHaveLength(3);
  center.syncSignals([], []);
  expect(toasts()).toEqual([h01, h16]);
  center.end(h16.id);
  center.end(h01.id);
  expect(toasts()).toEqual([h01]);
});

test("a confirmed Breakout (H03) and an Impulse (H05) are cards for 30 s, also when their Signal ends sooner", () => {
  const { center, toasts } = setup();
  const cards = [hint({ ruleId: "H03", eventId: "b1:confirmed" }), hint({ ruleId: "H05", tf: "5m", eventId: "i1" })];
  for (const h of cards) center.add(h);
  center.syncSignals([], []);
  vi.advanceTimersByTime(29_999);
  expect(toasts()).toHaveLength(2);
  vi.advanceTimersByTime(1);
  expect(toasts()).toEqual([]);
});

test("the history keeps the last 200 of the session", () => {
  const { center } = setup();
  const hints = Array.from({ length: 205 }, () => hint());
  for (const h of hints) center.add(h);
  expect(center.get().history).toHaveLength(200);
  expect(center.get().history[0]).toBe(hints.at(-1));
});

test("a fired Price Alert (H27) shows its card on any symbol's chart, until clicked", () => {
  const { center, toasts } = setup();
  const fired = hint({ ruleId: "H27", symbol: "ETHUSDT", tf: undefined, payload: { symbol: "ETHUSDT", side: "long", price: 3000, last: 3001 } });
  center.add(fired);
  center.add(hint({ symbol: "ETHUSDT" }));
  vi.advanceTimersByTime(3_600_000);
  expect(toasts()).toEqual([fired]);
  center.dismiss(fired.id);
  expect(toasts()).toEqual([]);
});

test("a pump at a 4h level (H28) shows on any symbol's chart; with «только избранное» a coin that is none waits for its own", () => {
  const { center, toasts, sounds } = setup();
  const pump = (symbol: string) => hint({ ruleId: "H28", symbol, tf: "5m", payload: { symbol, level: "PH", tf: "4h", from: 1, to: 1, beyond: 0 } });
  const first = pump("ETHUSDT");
  center.add(first);
  expect(toasts()).toEqual([first]);
  center.configure({}, (symbol) => symbol === "SOLUSDT");
  expect(toasts()).toEqual([]);
  const [other, starred] = [pump("DOGEUSDT"), pump("SOLUSDT")];
  center.add(other);
  center.add(starred);
  expect(toasts()).toEqual([starred]);
  expect(sounds).toEqual([first.id, starred.id]);
  center.setSymbol("DOGEUSDT");
  expect(toasts()).toEqual([other, starred]);
});

test("10% within an hour (H33) and a fall with BTC (H34) show on any symbol's chart, as a pump at a 4h level does", () => {
  const { center, toasts } = setup();
  const move = hint({ ruleId: "H33", symbol: "MEUSDT", tf: "5m", payload: { symbol: "MEUSDT", side: "long", pct: 10.2 } });
  const fall = hint({ ruleId: "H34", symbol: "SOLUSDT", tf: "5m", payload: { symbol: "SOLUSDT", side: "long", pct: -2.6, price: 67.1, take: 68.9, stop: 61.2, coins: 1 } });
  center.add(move);
  center.add(fall);
  expect(toasts()).toEqual([fall, move]);
});

test("pumps of other coins leave a critical card of the chart where it is", () => {
  const { center, toasts } = setup();
  const pump = () => hint({ ruleId: "H28", symbol: "ETHUSDT", tf: "5m", payload: { symbol: "ETHUSDT", level: "PH", tf: "4h", from: 1, to: 1, beyond: 0 } });
  const [critical, first, second, third] = [hint({ ruleId: "H16", eventId: undefined }), pump(), pump(), pump()];
  for (const h of [critical, first, second, third]) center.add(h);
  expect(toasts()).toEqual([third, second, critical]);
});

test("a repeating Price Alert has one card, its last firing; other alerts keep theirs", () => {
  const { center, toasts } = setup();
  const fired = (eventId: string) => hint({ ruleId: "H27", tf: undefined, eventId, payload: { symbol: "BTCUSDT", side: "long", price: 1, last: 1 } });
  const [first, other, second] = [fired("a:0"), fired("b:0"), fired("a:5")];
  for (const h of [first, other, second]) center.add(h);
  expect(toasts()).toEqual([second, other]);
  expect(center.get().history).toHaveLength(3);
});
