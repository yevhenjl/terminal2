import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseKlineRows } from "@/lib/exchange/binance/klines";
import type { Candle } from "@/lib/types";
import {
  approximatePoc, HTF_MS, levelLines, nextHtfLevels, periodLevels, periodStart, pocSourceTf, pocTouched,
} from "./period";

const H4 = HTF_MS["4h"];
const DAY = HTF_MS["1d"];
const candle = (t: number, o: number, h: number, l: number, c: number, v = 1): Candle => ({
  t, o, h, l, c, v, qv: v * c, takerBuyQv: 0, trades: 1, closed: true,
});

describe("periodStart", () => {
  it("cuts 4h and days on UTC boundaries", () => {
    const t = Date.UTC(2026, 11, 17, 13, 27);
    expect(periodStart("4h", t)).toBe(Date.UTC(2026, 11, 17, 12));
    expect(periodStart("1d", t)).toBe(Date.UTC(2026, 11, 17));
    expect(periodStart("1d", Date.UTC(2026, 11, 17))).toBe(Date.UTC(2026, 11, 17));
  });

  it("opens weeks on Monday 00:00 UTC, as Binance does", () => {
    // 2026-12-17 is a Thursday, 2026-12-14 the Monday before it
    expect(periodStart("1w", Date.UTC(2026, 11, 17, 13))).toBe(Date.UTC(2026, 11, 14));
    expect(periodStart("1w", Date.UTC(2026, 11, 14))).toBe(Date.UTC(2026, 11, 14));
    expect(periodStart("1w", Date.UTC(2026, 11, 13, 23, 59))).toBe(Date.UTC(2026, 11, 7));
    expect(new Date(periodStart("1w", Date.now())).getUTCDay()).toBe(1);
  });

  it("takes the POC from 5m for 4h and 1d, from 1h for 1w", () => {
    expect([pocSourceTf("4h"), pocSourceTf("1d"), pocSourceTf("1w")]).toEqual(["5m", "5m", "1h"]);
  });
});

describe("periodLevels", () => {
  // GET /fapi/v1/klines?interval=1d rows as Binance sends them (decimal strings), the last one forming
  const rows = [
    [Date.UTC(2026, 11, 17), "101500.10", "103210.00", "100877.40", "102400.50", "1000.5", Date.UTC(2026, 11, 18) - 1, "0", 1, "0", "0", "0"],
    [Date.UTC(2026, 11, 18), "102400.60", "104999.90", "101950.30", "104100.00", "1200.0", Date.UTC(2026, 11, 19) - 1, "0", 1, "0", "0", "0"],
    [Date.UTC(2026, 11, 19), "104100.10", "104800.00", "103700.00", "104350.20", "300.0", Date.UTC(2026, 11, 20) - 1, "0", 1, "0", "0", "0"],
  ];

  it("equals High / Low / Close of the REST candle of the previous period and Open of the current one", () => {
    const now = Date.UTC(2026, 11, 19, 7, 30);
    const daily = parseKlineRows(rows, now);
    const levels = periodLevels(daily, "1d", now);
    expect(levels).toMatchObject({
      prevT: Date.UTC(2026, 11, 18), curT: Date.UTC(2026, 11, 19), ph: 104999.9, pl: 101950.3, pc: 104100, o: 104100.1,
      pm: (104999.9 + 101950.3) / 2,
    });
    expect(levels?.cur).toEqual({ h: 104800, l: 103700 });
  });

  it("uses the previous close as Open until the first candle of the new period arrives", () => {
    const ks = [candle(0, 10, 12, 9, 11), candle(DAY, 11, 15, 10, 14)];
    const levels = periodLevels(ks, "1d", 2 * DAY + 5);
    expect(levels).toMatchObject({ ph: 15, pl: 10, pc: 14, o: 14, cur: null });
  });

  it("has no levels without the previous period's candle", () => {
    expect(periodLevels([candle(5 * DAY, 1, 2, 0.5, 1.5)], "1d", 5 * DAY + 1)).toBeNull();
    expect(periodLevels([candle(DAY, 1, 2, 0.5, 1.5)], "1d", 5 * DAY)).toBeNull();
  });

  it("takes ATR(14) up to the previous period, over fewer candles when the history is short", () => {
    const ks = Array.from({ length: 20 }, (_, i) => candle(i * DAY, 100, 102, 98, 100));
    // the forming candle's wide range does not count
    ks.push(candle(20 * DAY, 100, 200, 50, 100));
    expect(periodLevels(ks, "1d", 20 * DAY + 1)?.atr).toBeCloseTo(4);
    expect(periodLevels(ks.slice(0, 3), "1d", 2 * DAY + 1)?.atr).toBeCloseTo(4);
  });
});

describe("approximatePoc", () => {
  it("spreads each candle's volume evenly over its range and picks the fullest bin", () => {
    // bins of 1 from 100: [100;101) [101;102) [102;103) [103;104)
    const ks = [
      candle(0, 100, 104, 100, 103, 4), // 1 per bin
      candle(300_000, 102, 103, 102, 102.5, 3), // 3 into [102;103)
      candle(600_000, 101, 102, 101, 101.5, 2), // 2 into [101;102)
    ];
    expect(approximatePoc(ks, 0, DAY, 1)).toBe(102.5);
  });

  it("puts a candle with High = Low into a single bin", () => {
    const ks = [candle(0, 100, 104, 100, 103, 4), candle(300_000, 100.2, 100.2, 100.2, 100.2, 2)];
    expect(approximatePoc(ks, 0, DAY, 1)).toBe(100.5);
  });

  it("takes the lowest bin on a tie and only the candles of the period", () => {
    const ks = [
      candle(-300_000, 103, 103.5, 103, 103, 100), // before the period
      candle(0, 100, 101, 100, 101, 1), candle(300_000, 103, 104, 103, 104, 1),
      candle(DAY, 103, 104, 103, 104, 100), // after it
    ];
    expect(approximatePoc(ks, 0, DAY, 1)).toBe(100.5);
  });

  it("splits volume by overlap when a candle starts inside a bin", () => {
    // bins of 1 from 100; candle 100.5–102.5 (v 4): 1 into [100;101), 2 into [101;102), 1 into [102;103)
    const ks = [candle(0, 100, 100, 100, 100, 0), candle(300_000, 101, 102.5, 100.5, 102, 4), candle(600_000, 103, 103, 102.9, 103, 0.5)];
    expect(approximatePoc(ks, 0, DAY, 1)).toBe(101.5);
  });

  it("is null without candles or without volume", () => {
    expect(approximatePoc([], 0, DAY, 1)).toBeNull();
    expect(approximatePoc([candle(0, 1, 2, 0, 1, 0)], 0, DAY, 1)).toBeNull();
  });

  it("still finds a POC with a zero bin width (ATR 0), also on a flat period", () => {
    expect(approximatePoc([candle(0, 1, 2, 0, 1), candle(300_000, 1.5, 1.5, 1.5, 1.5, 5)], 0, DAY, 0)).toBeCloseTo(1.5, 2);
    expect(approximatePoc([candle(0, 5, 5, 5, 5), candle(300_000, 5, 5, 5, 5)], 0, DAY, 0)).toBe(5);
  });

  it("caps the bin count on a tiny bin width", () => {
    const ks = [candle(0, 100, 200, 100, 150, 1)];
    const poc = approximatePoc(ks, 0, DAY, 1e-9);
    expect(poc).not.toBeNull();
    expect(poc!).toBeGreaterThanOrEqual(100);
    expect(poc!).toBeLessThanOrEqual(200);
  });

  it("finds the fullest 0.1·ATR bin of a real day of 5m candles inside the day's range", () => {
    const fixture = JSON.parse(readFileSync("fixtures/binance/klines-BTCUSDT-5m.json", "utf8")) as { fetchedAt: number; rows: unknown[] };
    const ks = parseKlineRows(fixture.rows, fixture.fetchedAt);
    const from = periodStart("4h", ks[0].t);
    const inPeriod = ks.filter((k) => k.t >= from && k.t < from + H4);
    const low = Math.min(...inPeriod.map((k) => k.l));
    const high = Math.max(...inPeriod.map((k) => k.h));
    const width = (high - low) / 20;
    const poc = approximatePoc(ks, from, from + H4, width)!;
    expect(poc).toBeGreaterThan(low);
    expect(poc).toBeLessThan(high);
    // brute force over the same bins
    const sums = Array.from({ length: 21 }, (_, i) => inPeriod.reduce((s, k) => {
      const overlap = Math.min(k.h, low + (i + 1) * width) - Math.max(k.l, low + i * width);
      return s + (overlap > 0 ? (k.v * overlap) / (k.h - k.l) : 0);
    }, 0));
    const best = sums.indexOf(Math.max(...sums));
    expect(poc).toBeCloseTo(low + (best + 0.5) * width, 6);
  });
});

describe("naked POC and the lines", () => {
  it("is touched once the current period's range covers it", () => {
    expect(pocTouched(100, null)).toBe(false);
    expect(pocTouched(100, { h: 99.9, l: 95 })).toBe(false);
    expect(pocTouched(100, { h: 100, l: 95 })).toBe(true);
    expect(pocTouched(100, { h: 105, l: 101 })).toBe(false);
  });

  it("lists PH, PL, O, PM, POC and PC only when asked", () => {
    const levels = periodLevels([candle(0, 10, 12, 8, 11), candle(DAY, 11, 13, 10.5, 12)], "1d", DAY + 1)!;
    expect(levelLines(levels, null, false).map((l) => l.kind)).toEqual(["PH", "PL", "O", "PM"]);
    const lines = levelLines(levels, 10, true);
    expect(lines.map((l) => `${l.kind}:${l.price}`)).toEqual(["PH:12", "PL:8", "O:11", "PM:10", "POC:10", "PC:11"]);
    expect(lines.find((l) => l.kind === "POC")?.touched).toBe(false);
    expect(levelLines(levels, 11, false).find((l) => l.kind === "POC")?.touched).toBe(true);
  });

  it("cycles 4h → 1d → 1w → off with L", () => {
    expect([nextHtfLevels("4h"), nextHtfLevels("1d"), nextHtfLevels("1w"), nextHtfLevels("off")]).toEqual(["1d", "1w", "off", "4h"]);
  });
});
