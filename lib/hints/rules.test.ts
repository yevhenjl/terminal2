import { expect, test } from "vitest";
import { HintEngine } from "./engine";
import { above, CLIENT_RULES, HINT_CATALOG, HINT_RULE_IDS, hintRuleSettings, type HintRule } from "./rules";
import { hintText } from "./texts";

const AT = { symbol: "BTCUSDT", tf: "5m" as const };
/** A rule on one number, over 10, with a cooldown. */
const rule = (cooldownSec: number): HintRule<{ x: number }> => ({
  id: "H16", severity: "critical", cooldownSec, scope: "client", evaluate: ({ x, active }) => (above(x, 10, active) ? { x } : null),
});

test("every text fits 80 characters, with small and large numbers; a tiny price keeps its digits", () => {
  const payloads = [
    { level: 0.00000123, dist: 0.1234, rvol: 1.84, pct: -12.345, reason: "ws" },
    { level: 123456.78, dist: 0.3, rvol: "—", pct: 104.04, reason: "book" },
  ];
  for (const id of HINT_RULE_IDS) for (const p of payloads) expect(hintText(id, p).length).toBeLessThanOrEqual(80);
  expect(hintText("H01", payloads[0])).toBe("Внимание! Возможен пробой вверх (0.00000123, 0.12%)");
  expect(hintText("H03", payloads[1])).toBe("Пробой подтверждён объёмом ×—");
  expect(hintText("H05", payloads[1])).toBe("Импульс +104% за 5 мин, риск отката");
});

test("rule defaults: on, every severity; H03 and H05 are silent, their Signal already sounds", () => {
  expect(hintRuleSettings({}, "H01")).toEqual({ enabled: true, sound: true, minSeverity: "info" });
  expect(HINT_RULE_IDS.filter((id) => !hintRuleSettings({}, id).sound)).toEqual(["H03", "H05"]);
  const mine = { enabled: false, sound: false, minSeverity: "critical" as const };
  expect(hintRuleSettings({ H01: mine }, "H01")).toBe(mine);
  expect(HINT_CATALOG.H16.scope).toBe("client");
});

test("a Hint repeats no sooner than its cooldown: while the condition holds, and when it comes back", () => {
  const engine = new HintEngine([rule(60)]);
  const ids = (x: number, sec: number) => engine.step(AT, { x }, sec * 1000).raised.map((h) => h.ts / 1000);
  expect(ids(11, 0)).toEqual([0]);
  expect(ids(11, 30)).toEqual([]);
  expect(ids(1, 31)).toEqual([]); // gone
  expect(ids(11, 40)).toEqual([]); // back within the cooldown
  expect(ids(11, 59.9)).toEqual([]);
  expect(ids(11, 60)).toEqual([60]);
  // another symbol, and another timeframe, have a cooldown of their own
  expect(engine.step({ symbol: "ETHUSDT", tf: "5m" }, { x: 11 }, 61_000).raised).toHaveLength(1);
  expect(engine.step({ symbol: "BTCUSDT", tf: "15m" }, { x: 11 }, 61_000).raised).toHaveLength(1);
});

test("a repeat ends the Hint before it, so no critical card is left behind when the condition is over", () => {
  const engine = new HintEngine([rule(60)]);
  const first = engine.step(AT, { x: 11 }, 0).raised;
  const repeat = engine.step(AT, { x: 11 }, 60_000);
  expect(repeat.ended).toEqual(first);
  expect(engine.step(AT, { x: 1 }, 61_000).ended).toEqual(repeat.raised);
});

test("a Hint's time is whole milliseconds, whatever the clock offset", () => {
  expect(new HintEngine([rule(0)]).step(AT, { x: 11 }, 1000.5).raised[0]).toMatchObject({ ts: 1001, id: "H16:BTCUSDT:5m:1001" });
});

test("without a cooldown a Hint comes once each time its condition appears", () => {
  const engine = new HintEngine([rule(0)]);
  const raised = [11, 12, 13, 1, 11, 11].map((x, i) => engine.step(AT, { x }, i * 1000).raised.length);
  expect(raised).toEqual([1, 0, 0, 0, 1, 0]);
});

test("hysteresis: a condition that holds lets go only 15% below the threshold", () => {
  const engine = new HintEngine([rule(0)]);
  const step = (x: number, i: number) => engine.step(AT, { x }, i * 1000);
  expect(step(9, 0).raised).toHaveLength(0);
  expect(step(10.1, 1).raised).toHaveLength(1);
  expect(step(9, 2)).toEqual({ raised: [], ended: [] }); // above 8.5: still on, so no flicker
  expect(step(10.1, 3).raised).toHaveLength(0);
  expect(step(8.4, 4).ended).toHaveLength(1);
});

test("a rule that is switched off ends its Hint; `release` ends them all and keeps the cooldown", () => {
  const engine = new HintEngine([rule(60)]);
  const [hint] = engine.step(AT, { x: 11 }, 0).raised;
  expect(engine.step(AT, { x: 11 }, 1000, () => false).ended).toEqual([hint]);
  expect(engine.step(AT, { x: 11 }, 60_000).raised).toHaveLength(1);
  expect(engine.release()).toHaveLength(1);
  expect(engine.release()).toEqual([]);
  expect(engine.step(AT, { x: 11 }, 70_000).raised).toEqual([]);
});

test("H16: data older than 5 s, or a book out of sync for more than 2 s; a book that is loading or hidden is fine", () => {
  const h16 = CLIENT_RULES.find((r) => r.id === "H16")!;
  const at = (dataAgeMs: number, bookLostMs: number | null, active = false) => h16.evaluate({ dataAgeMs, bookLostMs, active });
  expect(at(5000, null)).toBeNull();
  expect(at(5001, null)).toEqual({ reason: "ws", ageSec: 5 });
  expect(at(4500, null, true)).toEqual({ reason: "ws", ageSec: 4 });
  expect(at(100, 2000)).toBeNull();
  expect(at(100, 2001)).toEqual({ reason: "book", ageSec: 2 });
  expect(at(100, null, true)).toBeNull();
});
