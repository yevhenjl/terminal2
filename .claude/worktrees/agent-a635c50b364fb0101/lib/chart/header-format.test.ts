import { expect, test } from "vitest";
import { formatChange24h, formatFunding8h } from "./header-format";

test("24h change is a signed percent with two decimals", () => {
  expect(formatChange24h(1.234)).toBe("+1.23%");
  expect(formatChange24h(-0.267)).toBe("-0.27%");
  expect(formatChange24h(0)).toBe("0.00%");
  expect(formatChange24h(null)).toBe("—");
});

test("funding is the 8 h rate as a signed percent with four decimals", () => {
  expect(formatFunding8h(0.0001)).toBe("+0.0100%");
  expect(formatFunding8h(-0.00005)).toBe("-0.0050%");
  expect(formatFunding8h(0.00006772)).toBe("+0.0068%");
  expect(formatFunding8h(null)).toBe("—");
});
