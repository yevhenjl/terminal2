import { expect, test } from "vitest";
import { formatCrosshairTime, formatTickMark } from "./time-format";

// 2026-12-17T08:30:00Z
const SEC = Date.UTC(2026, 11, 17, 8, 30) / 1000;
const local = (d: Date) => ({ h: String(d.getHours()).padStart(2, "0"), m: String(d.getMinutes()).padStart(2, "0") });

test("tick marks show local time of day", () => {
  const { h, m } = local(new Date(SEC * 1000));
  expect(formatTickMark(SEC, false)).toBe(`${h}:${m}`);
});

test("day boundaries show the local date", () => {
  expect(formatTickMark(SEC, true)).toMatch(/^\d{2}\.\d{2}$/);
});

test("crosshair label has date and time", () => {
  expect(formatCrosshairTime(SEC)).toMatch(/\d{2}\.\d{2}.*\d{2}:\d{2}/);
});
