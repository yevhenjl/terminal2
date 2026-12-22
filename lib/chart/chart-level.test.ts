import { expect, test } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { levelAt, type ChartLevel } from "./chart-level";

const { reachPx } = DEFAULTS.alerts.levelButton;
const level = (key: string, price: number): ChartLevel => ({ key, label: key, price });
const toY = (price: number) => 1000 - price;

test("the nearest line within reach, the first one of a tie, none off the scale or before the line starts", () => {
  const at = (y: number, levels: ChartLevel[] = [level("PH", 500), level("fib", 503), level("same", 503)], x = 100) => levelAt(levels, { x, y }, toY)?.key;
  expect(at(500)).toBe("PH");
  expect(at(498)).toBe("fib");
  expect(at(500 + reachPx)).toBe("PH");
  expect(at(500 + reachPx + 1)).toBeUndefined();
  expect(at(500, [{ ...level("fib", 500), fromX: 101 }])).toBeUndefined();
  expect(at(500, [{ ...level("fib", 500), fromX: 100 }])).toBe("fib");
  expect(levelAt([level("PH", 500)], { x: 0, y: 500 }, () => null)).toBeNull();
});

test("a text counts wherever its line starts, and before a line that runs near it", () => {
  const fib = { ...level("fib", 500), fromX: 300, textBox: { left: 100, right: 200, top: 486, bottom: 500 } };
  const levels = [level("PH", 512), fib];
  expect(levelAt(levels, { x: 150, y: 489 }, toY)?.key).toBe("fib");
  expect(levelAt(levels, { x: 99, y: 489 }, toY)?.key).toBe("PH");
  expect(levelAt(levels, { x: 150, y: 485 }, () => null)).toBeNull();
});
