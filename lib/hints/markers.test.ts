import { expect, test } from "vitest";
import { hintMarkers, hintMarks, hintMoment } from "./markers";
import { makeHint, type HintInput } from "./rules";

const M5 = 300_000;
const T = 1_800_000_000_000;
const candles = [0, 1, 2, 3, 4, 5].map((i) => ({ t: T + i * M5 }));
const hint = (over: Partial<HintInput>) => makeHint({ ruleId: "H01", ts: T, symbol: "BTCUSDT", tf: "15m", eventId: `${over.ts}`, payload: { side: "long" }, ...over });

test("a Hint is about its own moment, and no later than the candle it speaks of", () => {
  expect(hintMoment(hint({ ts: T + 7 * 60_000, candleTime: T }))).toBe(T + 7 * 60_000);
  expect(hintMoment(hint({ ruleId: "H03", ts: T + 3 * M5 + 2000, candleTime: T }))).toBe(T + 3 * M5 - 1);
  expect(hintMoment(hint({ ts: T + 5, tf: undefined }))).toBe(T + 5);
});

test("marks stand on the shown candles of the symbol; repeats of a rule on one candle share a mark, oldest first", () => {
  const newestFirst = [
    hint({ ruleId: "H03", ts: T + 3 * M5 + 2000, candleTime: T }),
    hint({ ts: T + M5 + 2000, candleTime: T }), hint({ ts: T + M5 + 1000, candleTime: T }),
    hint({ ts: T, symbol: "ETHUSDT" }), hint({ ts: T - M5 }),
  ];
  const marks = hintMarks(newestFirst, "BTCUSDT", candles, M5);
  expect(marks.map((m) => [(m.t - T) / M5, m.ruleId, m.hints.length])).toEqual([[1, "H01", 2], [2, "H03", 1]]);
  expect(marks[0].hints[0].ts).toBeLessThan(marks[0].hints[1].ts);
  expect(hintMarks([], "BTCUSDT", candles, M5)).toEqual([]);
});

test("markers: an arrow along the side, a circle without one, the rule ID as text", () => {
  const of = (over: Partial<HintInput>) => hintMarkers(hintMarks([hint(over)], "BTCUSDT", candles, M5))[0];
  expect(of({})).toMatchObject({ time: T / 1000, text: "H01", position: "belowBar", shape: "arrowUp" });
  expect(of({ ruleId: "H02", payload: { side: "short" } })).toMatchObject({ position: "aboveBar", shape: "arrowDown" });
  expect(of({ ruleId: "H16", payload: { reason: "ws" } })).toMatchObject({ position: "aboveBar", shape: "circle" });
});
