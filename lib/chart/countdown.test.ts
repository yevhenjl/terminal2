import { describe, expect, test } from "vitest";
import { candleCloseCountdownMs, formatCandleCountdown, formatFundingCountdown, tfMs } from "./countdown";

describe("tfMs", () => {
  test("interval lengths", () => {
    expect(tfMs("1m")).toBe(60_000);
    expect(tfMs("5m")).toBe(300_000);
    expect(tfMs("15m")).toBe(900_000);
    expect(tfMs("1h")).toBe(3_600_000);
    expect(tfMs("4h")).toBe(14_400_000);
  });
});

describe("candleCloseCountdownMs", () => {
  test("time from now to the end of the forming candle", () => {
    const open = 1_797_492_300_000;
    expect(candleCloseCountdownMs(open + 100_000, open, "5m")).toBe(200_000);
  });

  test("never negative while the next candle has not arrived yet", () => {
    const open = 1_797_492_300_000;
    expect(candleCloseCountdownMs(open + 301_000, open, "5m")).toBe(0);
  });

  test("the exchange clock offset moves «now»", () => {
    const open = 1_000_000;
    expect(candleCloseCountdownMs(open + 100_000, open, "5m", 20_000)).toBe(180_000);
  });
});

describe("formatCandleCountdown (mm:ss)", () => {
  test.each([
    [0, "00:00"],
    [1, "00:01"], // a started second still counts, so 00:00 only appears at the close
    [59_000, "00:59"],
    [272_000, "04:32"],
    [3_600_000, "60:00"],
    [3_600_001, "1:00:01"], // a 4h candle
    [14_400_000, "4:00:00"],
  ])("%d ms -> %s", (ms, text) => {
    expect(formatCandleCountdown(ms)).toBe(text);
  });
});

describe("formatFundingCountdown (hh:mm:ss)", () => {
  test.each([
    [0, "00:00:00"],
    [3_725_000, "01:02:05"],
    [28_800_000, "08:00:00"],
    [-5_000, "00:00:00"],
  ])("%d ms -> %s", (ms, text) => {
    expect(formatFundingCountdown(ms)).toBe(text);
  });
});
