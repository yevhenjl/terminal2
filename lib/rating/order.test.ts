import { expect, test } from "vitest";
import { byMoveToCost, moveToCost } from "./order";

const row = (symbol: string, sr: number, costRatio: number | null) => ({ symbol, sr, features: { costRatio } });

test("the move of a 5m candle in round trips is one over CR; unknown without a spread", () => {
  expect(moveToCost(row("AUSDT", 1, 0.2))).toBe(5);
  expect(moveToCost(row("AUSDT", 1, null))).toBeNull();
  expect(moveToCost(row("AUSDT", 1, 0))).toBeNull();
});

test("the most move for the costs goes first, whatever its SR; equal ones by SR, unknown ones last", () => {
  const rows = [row("QUIETUSDT", 80, 0.9), row("BLINDUSDT", 90, null), row("WIDEUSDT", 40, 0.2), row("TWINUSDT", 60, 0.2)];
  expect(byMoveToCost(rows).map((r) => r.symbol)).toEqual(["TWINUSDT", "WIDEUSDT", "QUIETUSDT", "BLINDUSDT"]);
  expect(rows[0].symbol).toBe("QUIETUSDT"); // the event is not changed
});
