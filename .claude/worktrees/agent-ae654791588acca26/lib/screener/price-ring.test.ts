import { describe, expect, test } from "vitest";
import { PriceRing } from "./price-ring";

describe("PriceRing: per-second prices and the 5m change (PRD §3, §9)", () => {
  test("change over 300 s is the percent move against the price 300 s ago", () => {
    const ring = new PriceRing(360);
    ring.push(1000, 100);
    ring.push(1300, 105);
    expect(ring.changePct(1300, 300)).toBeCloseTo(5);
  });

  test("a fall is negative", () => {
    const ring = new PriceRing(360);
    ring.push(1000, 200);
    ring.push(1300, 190);
    expect(ring.changePct(1300, 300)).toBeCloseTo(-5);
  });

  test("is null while less than the window of history exists", () => {
    const ring = new PriceRing(360);
    ring.push(1000, 100);
    ring.push(1100, 110);
    expect(ring.changePct(1100, 300)).toBeNull();
  });

  test("a missing second takes the last price known before it", () => {
    const ring = new PriceRing(360);
    ring.push(1000, 100);
    ring.push(1100, 120); // nothing recorded for seconds 1101 … 1399
    ring.push(1400, 110);
    // price 300 s before 1400 is second 1100 → 120
    expect(ring.changePct(1400, 300)).toBeCloseTo((110 / 120 - 1) * 100);
  });

  test("keeps only the last 360 seconds: older prices are overwritten", () => {
    const ring = new PriceRing(360);
    for (let t = 0; t <= 1000; t++) ring.push(t, 100 + t);
    expect(ring.priceAt(1000)).toBe(1100);
    expect(ring.priceAt(641)).toBe(741); // 359 s back
    expect(ring.priceAt(640)).toBeNull(); // 360 s back is gone
    expect(ring.changePct(1000, 300)).toBeCloseTo((1100 / 800 - 1) * 100);
  });

  test("a second that goes back (the clock offset was re-measured) is ignored", () => {
    const ring = new PriceRing(360);
    ring.push(1000, 100);
    ring.push(1300, 105);
    ring.push(1299, 999);
    expect(ring.priceAt(1299)).toBe(100);
    expect(ring.changePct(1300, 300)).toBeCloseTo(5);
  });

  test("an empty ring knows no price", () => {
    const ring = new PriceRing(360);
    expect(ring.priceAt(1000)).toBeNull();
    expect(ring.changePct(1000, 300)).toBeNull();
  });

  test("is null for a zero base price", () => {
    const ring = new PriceRing(360);
    ring.push(1000, 0);
    ring.push(1300, 5);
    expect(ring.changePct(1300, 300)).toBeNull();
  });
});
