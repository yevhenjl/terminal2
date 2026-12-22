import { expect, test } from "vitest";
import { HtfLevelsPrimitive } from "./htf-levels-primitive";

test("names the lines it draws: the period levels and both edges of every zone", () => {
  const primitive = new HtfLevelsPrimitive();
  expect(primitive.levels()).toEqual([]);
  primitive.setFrame({
    htf: "1d", lines: [{ kind: "PH", price: 110 }, { kind: "POC", price: 104, touched: true }],
    zones: [{ key: "high:1", lo: 112, hi: 115, role: "R", strength: 7, broken: false }],
  });
  expect(primitive.levels()).toEqual([
    { key: "PH", label: "1д PH", price: 110 },
    { key: "POC", label: "1д POC", price: 104 },
    { key: "high:1|lo", label: "1Д R S7", price: 112 },
    { key: "high:1|hi", label: "1Д R S7", price: 115 },
  ]);
  primitive.setFrame(null);
  expect(primitive.levels()).toEqual([]);
});
