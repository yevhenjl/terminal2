import { describe, expect, test } from "vitest";
import { defaultLogicalRange, firstVisibleIndex } from "./viewport";

test("shows the last 150 of 1000 candles with a 12-bar right offset", () => {
  expect(defaultLogicalRange(1000)).toEqual({ from: 850, to: 1011 });
});

test("short histories start at the first bar", () => {
  expect(defaultLogicalRange(30)).toEqual({ from: 0, to: 41 });
});

describe("firstVisibleIndex (i₀ of CVD, PRD §8)", () => {
  test("first candle whose centre is on screen, clamped to the series", () => {
    expect(firstVisibleIndex(null, 10)).toBe(0);
    expect(firstVisibleIndex({ from: 3.2 }, 10)).toBe(4);
    expect(firstVisibleIndex({ from: 3 }, 10)).toBe(3);
    expect(firstVisibleIndex({ from: -5 }, 10)).toBe(0);
    expect(firstVisibleIndex({ from: 50 }, 10)).toBe(9);
    expect(firstVisibleIndex({ from: 2 }, 0)).toBe(0);
  });
});

test("makes room right of the last candle for the book strip", () => {
  // 150 bars + offset over 1000 px, 168 px kept free: offset = ceil(150·168 / 832) = 31
  expect(defaultLogicalRange(1000, { reservePx: 168, paneWidthPx: 1000 })).toEqual({ from: 850, to: 1030 });
  // a pane too narrow to spare it keeps the plain offset
  expect(defaultLogicalRange(1000, { reservePx: 168, paneWidthPx: 300 })).toEqual({ from: 850, to: 1011 });
});
