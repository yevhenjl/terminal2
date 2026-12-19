import { describe, expect, test } from "vitest";
import { fundingIntervalHours, normalizeFunding8h, parseFundingInfo } from "./funding";

describe("normalizeFunding8h", () => {
  // PRD §2: rate8h = rate · 8 / fundingIntervalHours
  test("a 4 h symbol pays twice per 8 h, so its rate doubles", () => {
    expect(normalizeFunding8h(0.0001, 4)).toBeCloseTo(0.0002, 12);
  });

  test("an 8 h symbol is unchanged", () => {
    expect(normalizeFunding8h(0.0001, 8)).toBe(0.0001);
  });

  test("a 1 h symbol is multiplied by 8, a negative rate keeps its sign", () => {
    expect(normalizeFunding8h(-0.00005, 1)).toBeCloseTo(-0.0004, 12);
  });

  test("a non-positive interval is rejected instead of dividing by zero", () => {
    expect(() => normalizeFunding8h(0.0001, 0)).toThrow();
    expect(() => normalizeFunding8h(0.0001, -4)).toThrow();
  });
});

describe("fundingInfo", () => {
  const raw = [
    { symbol: "GTCUSDT", adjustedFundingRateCap: "0.02000000", fundingIntervalHours: 4, disclaimer: false, updateTime: 1 },
    { symbol: "XYZUSDT", fundingIntervalHours: 1 },
    { symbol: "BADUSDT", fundingIntervalHours: 0 },
  ];

  test("parses the interval per symbol and skips unusable rows", () => {
    const info = parseFundingInfo(raw);
    expect(info.get("GTCUSDT")).toBe(4);
    expect(info.get("XYZUSDT")).toBe(1);
    expect(info.has("BADUSDT")).toBe(false);
  });

  test("a symbol without a record is an 8 h symbol (PRD §2)", () => {
    expect(fundingIntervalHours(parseFundingInfo(raw), "BTCUSDT")).toBe(8);
    expect(fundingIntervalHours(parseFundingInfo(raw), "GTCUSDT")).toBe(4);
  });

  test("rejects a payload that is not a list", () => {
    expect(() => parseFundingInfo({})).toThrow();
  });
});
