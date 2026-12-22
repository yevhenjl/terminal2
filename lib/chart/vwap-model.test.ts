import { describe, expect, test } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { lastSwingLeg } from "@/lib/fib/zigzag";
import { vwapFrom } from "@/lib/indicators/vwap";
import type { Candle } from "@/lib/types";
import { buildVwapModel, hasMinuteGap, sessionVwap, swingLegAnchorT } from "./vwap-model";

const MIN = 60_000;
const now = Date.UTC(2026, 11, 19, 6, 30, 20);
const day = Date.UTC(2026, 11, 19);

/** 1m candles ending with the one forming at `now`, swinging enough for a ZigZag on 5m. */
function minutes(count: number): Candle[] {
  const last = Math.floor(now / MIN) * MIN;
  return Array.from({ length: count }, (_, i) => {
    const t = last - (count - 1 - i) * MIN;
    const p = 1000 + Math.sin(t / MIN / 40) * 30;
    return { t, o: p, h: p + 2, l: p - 2, c: p + 1, v: 1 + ((t / MIN) % 5), qv: 0, takerBuyQv: 0, trades: 1, closed: i < count - 1 };
  });
}

/** Chart bars of `tfMs` built from the 1m candles. */
function aggregate(oneMinute: Candle[], tfMs: number): Candle[] {
  const out = new Map<number, Candle>();
  for (const k of oneMinute) {
    const t = Math.floor(k.t / tfMs) * tfMs;
    const b = out.get(t);
    if (!b) out.set(t, { ...k, t });
    else out.set(t, { ...b, h: Math.max(b.h, k.h), l: Math.min(b.l, k.l), c: k.c, v: b.v + k.v, closed: k.closed });
  }
  return [...out.values()];
}

const oneMinute = minutes(1500);
const input = (tfMs: number, manualT: number | null = null) => ({
  oneMinute, oneMinuteFromListing: false, bars: aggregate(oneMinute, tfMs), tfMs, nowMs: now, manualT,
  zigzag: DEFAULTS.fib.zigzag, bands: DEFAULTS.vwap.bands,
});

describe("VWAP model (PRD §5)", () => {
  test("session line starts at 00:00 UTC and ends at the latest 1m value on every timeframe", () => {
    const last = vwapFrom(oneMinute, day, DEFAULTS.vwap.bands).at(-1)!;
    for (const tf of [MIN, 5 * MIN, 15 * MIN, 60 * MIN]) {
      const model = buildVwapModel(input(tf));
      expect(model.sessionFrom).toBe(day);
      expect(model.session[0].t).toBe(day);
      expect(model.session.at(-1)!.point).toEqual(last);
    }
  });

  test("closed bars of every timeframe carry the value at their close, the same at the same moment", () => {
    const byClose = (tf: number) => new Map(buildVwapModel(input(tf)).session.map(({ t, point }) => [t + tf, point.vwap]));
    const m1 = byClose(MIN);
    const m5 = byClose(5 * MIN);
    const h1 = byClose(60 * MIN);
    const closes = [...h1.keys()].slice(0, -1); // the forming hour ends in the future
    expect(closes.length).toBeGreaterThan(3);
    for (const end of closes) {
      expect(m5.get(end)).toBe(h1.get(end));
      expect(m1.get(end)).toBe(h1.get(end));
      // the value at the close: the VWAP over every minute of the day up to it, nothing at the bar's open
      expect(h1.get(end)).toBe(vwapFrom(oneMinute.filter((k) => k.t < end), day, DEFAULTS.vwap.bands).at(-1)!.vwap);
    }
  });

  test("a manual anchor gives the same value on every timeframe", () => {
    const anchor = day - 3 * 60 * MIN; // 21:00 UTC the day before, a bar start on every TF
    const values = [MIN, 5 * MIN, 15 * MIN, 60 * MIN].map((tf) => buildVwapModel(input(tf, anchor)));
    for (const m of values) {
      expect(m.anchor).toBe("manual");
      expect(m.anchorT).toBe(anchor);
      expect(m.anchored[0].t).toBe(anchor);
      expect(m.anchored.at(-1)!.point.vwap).toBe(values[0].anchored.at(-1)!.point.vwap);
    }
  });

  test("without a manual anchor it starts at point A of the Swing Leg of the closed chart candles", () => {
    const bars = aggregate(oneMinute, 5 * MIN);
    const leg = lastSwingLeg(bars.slice(0, -1), DEFAULTS.fib.zigzag)!;
    expect(leg).not.toBeNull();
    const model = buildVwapModel(input(5 * MIN));
    expect(model.anchor).toBe("leg");
    expect(model.anchorT).toBe(bars[leg.a.index].t);
    expect(swingLegAnchorT(bars, 5 * MIN, now, DEFAULTS.fib.zigzag)).toBe(bars[leg.a.index].t);
    expect(model.anchored[0].t).toBe(bars[leg.a.index].t);
  });

  test("an anchor older than the loaded 1m candles is not drawn, unless the history starts at the listing", () => {
    const old = oneMinute[0].t - 60 * MIN;
    expect(buildVwapModel(input(60 * MIN, old))).toMatchObject({ anchor: "tooOld", anchored: [] });
    expect(buildVwapModel({ ...input(60 * MIN, old), oneMinuteFromListing: true }).anchored.length).toBeGreaterThan(0);
  });

  test("no chart candles yet: the leg anchor is loading, not missing", () => {
    expect(buildVwapModel({ ...input(5 * MIN), bars: [] }).anchor).toBe("loading");
  });

  test("a missing minute is a gap", () => {
    expect(hasMinuteGap(oneMinute)).toBe(false);
    expect(hasMinuteGap([...oneMinute.slice(0, 10), ...oneMinute.slice(70)])).toBe(true);
  });

  test("no 1m candles yet: nothing drawn, the anchor is loading", () => {
    const model = buildVwapModel({ ...input(5 * MIN, day), oneMinute: [] });
    expect(model).toMatchObject({ session: [], anchored: [], anchor: "loading" });
  });
});

test("sessionVwap: the last point's VWAP and σ, and the minutes since 00:00 UTC or since the listing", () => {
  const oneMinute = minutes(600);
  const input = {
    oneMinute, oneMinuteFromListing: false, bars: aggregate(oneMinute, 5 * MIN), tfMs: 5 * MIN, nowMs: now, manualT: null,
    zigzag: DEFAULTS.fib.zigzag, bands: DEFAULTS.vwap.bands,
  };
  const point = vwapFrom(oneMinute, day, [1, 2, 2.5]).at(-1)!;
  const got = sessionVwap(buildVwapModel(input), oneMinute, DEFAULTS.vwap.bands)!;
  expect(got.vwap).toBeCloseTo(point.vwap, 8);
  expect(got.vwap + 2.5 * got.sigma).toBeCloseTo(point.upper25, 8);
  expect(got.minutes).toBe(6 * 60 + 31); // 00:00 … 06:30
  const listed = oneMinute.slice(-20);
  expect(sessionVwap(buildVwapModel({ ...input, oneMinute: listed, oneMinuteFromListing: true }), listed, DEFAULTS.vwap.bands)!.minutes).toBe(20);
  // too short a history: no session line, so nothing to be far from
  expect(sessionVwap(buildVwapModel({ ...input, oneMinute: listed }), listed, DEFAULTS.vwap.bands)).toBeNull();
});
