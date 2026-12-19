import { expect, test } from "vitest";
import { precisionFromTickSize, priceFormatFromTickSize } from "./price-format";

test.each([
  ["0.10", 1], ["0.1", 1], ["0.01", 2], ["1", 0], ["10", 0], ["0.00001", 5], ["0.0000001", 7],
  [0.5, 1], [1e-7, 7],
])("precision of tickSize %s is %i", (tick, precision) => {
  expect(precisionFromTickSize(tick)).toBe(precision);
});

test("price format carries precision and minMove, so BTC and meme coins differ", () => {
  expect(priceFormatFromTickSize("0.10")).toEqual({ type: "price", precision: 1, minMove: 0.1 });
  expect(priceFormatFromTickSize("0.00001")).toEqual({ type: "price", precision: 5, minMove: 0.00001 });
});

test.each(["0", "-1", "abc", ""])("rejects invalid tickSize %j", (tick) => {
  expect(() => precisionFromTickSize(tick)).toThrow();
});
