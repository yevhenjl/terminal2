import { describe, expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { BreakoutTracker, breakoutContext, breakoutStrength, TF15_MS, type BreakoutContext, type BreakoutInput } from "./breakout";

const T0 = 1_800_000_000_000 - (1_800_000_000_000 % TF15_MS); // open of the newest closed candle
const MIN = 60_000;

const ctx = (over: Partial<BreakoutContext> = {}): BreakoutContext => ({
  t: T0, high: 100, low: 90, atr: 2, touchesUp: 3, touchesDown: 2, squeeze: 0.8, consolidation: true, ema50: 95,
  volumes: new Array(20).fill(1000), ...over,
});

const candle = (t: number, o: number, c: number, over: Partial<Candle> = {}): Candle => ({
  t, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 10, qv: 1000, takerBuyQv: 600, trades: 10, closed: false, ...over,
});

/** One second of input: the forming candle opened right after `context.t`, priced at `price`. */
function input(price: number, over: Partial<BreakoutInput> = {}, context = ctx()): BreakoutInput {
  const forming = candle(context.t + TF15_MS, 98, price);
  return { ctx: context, forming, price, rvol: 1, lastClosed: null, oiChg3Pct: 1.5, ...over };
}

describe("Breakout Strength (PRD §10.3)", () => {
  test("30·c((RVOL−1)/2) + 20·Squeeze + 15·c(T/4) + 15·c(ΔOI/3) + 10·c((share−0.5)/0.15) + 10·trend", () => {
    // 15 + 16 + 11.25 + 7.5 + 6.67 + 10 = 66.4
    expect(breakoutStrength({ rvol: 2, squeeze: 0.8, touches: 3, oiChg3Pct: 1.5, takerShare: 0.6, trend: true })).toBe(66);
    expect(breakoutStrength({ rvol: 5, squeeze: 1, touches: 9, oiChg3Pct: 10, takerShare: 1, trend: true })).toBe(100);
    expect(breakoutStrength({ rvol: 0.5, squeeze: 0, touches: 0, oiChg3Pct: -4, takerShare: 0.2, trend: false })).toBe(0);
  });

  test("an unknown term is left out and the others scale back to 100", () => {
    // (66.42 − 7.5) / 85 · 100 = 69.3
    expect(breakoutStrength({ rvol: 2, squeeze: 0.8, touches: 3, oiChg3Pct: null, takerShare: 0.6, trend: true })).toBe(69);
  });
});

describe("HTF Zones in the Breakout Strength (PRD §5 «Связь с подсказками и сигналами»)", () => {
  // level 100, ATR15 2: a long break at 100.3
  const strengthWith = (zones: BreakoutInput["zones"], price = 100.3) => {
    const [raised] = new BreakoutTracker().step("A", input(price, { rvol: 1.6, zones }), T0 + TF15_MS + 5 * MIN);
    return raised.row.strength;
  };

  test("+5 when the level breaks together with a resistance zone, −5 when a strong one stands right behind it", () => {
    const base = strengthWith(null);
    expect(strengthWith([])).toBe(base);
    expect(strengthWith([{ lo: 99.6, hi: 100.2, role: "R", strength: 4 }])).toBe(base + 5);
    expect(strengthWith([{ lo: 101.5, hi: 103, role: "R", strength: 6 }])).toBe(base - 5);
    expect(strengthWith([{ lo: 101.5, hi: 103, role: "R", strength: 5 }])).toBe(base);
  });

  test("stays within 0…100", () => {
    const strong = { rvol: 5, oiChg3Pct: 10, forming: candle(T0 + TF15_MS, 98, 100.3, { takerBuyQv: 1000 }) };
    const [raised] = new BreakoutTracker().step("A", input(100.3, { ...strong, zones: [{ lo: 99.6, hi: 100.2, role: "R", strength: 4 }] }, ctx({ squeeze: 1, touchesUp: 4 })), T0 + TF15_MS + 5 * MIN);
    expect(raised.row.strength).toBe(100);
  });
});

describe("context of the closed 15m candles", () => {
  test("H_N / L_N over the last 20, touches within 0.25·ATR, ATR, consolidation", () => {
    // 200 calm candles (range 1) with highs at 101 in three of the last 20
    const closed: Candle[] = Array.from({ length: 200 }, (_, i) => {
      const top = i >= 180 && i % 6 === 0 ? 101 : 100.5;
      return { ...candle(T0 - (199 - i) * TF15_MS, 100, 100.2), h: top, l: 99.5, closed: true };
    });
    const c = breakoutContext(closed)!;
    expect(c.t).toBe(T0);
    expect(c.high).toBe(101);
    expect(c.low).toBe(99.5);
    expect(c.atr).toBeGreaterThan(1);
    expect(c.touchesUp).toBe(closed.slice(-20).filter((k) => k.h === 101).length);
    expect(c.touchesDown).toBe(20);
    expect(c.consolidation).toBe(true);
    expect(c.ema50).toBeCloseTo(100.2, 6);
    expect(breakoutContext(closed.slice(0, 10))).toBeNull();
  });
});

describe("state machine (long; short is the mirror)", () => {
  test("«Готовится» within 0.3·ATR below H_N with consolidation and T ≥ 2; it lapses after a minute away", () => {
    const tracker = new BreakoutTracker();
    let now = T0 + TF15_MS + MIN;
    const [raised] = tracker.step("SOLUSDT", input(99.5), now);
    expect(raised.type).toBe("raised");
    expect(raised.row).toMatchObject({ side: "long", state: "preparing", level: 100, distPct: -0.5, distAtr: -0.25 });
    expect(tracker.step("SOLUSDT", input(99.0), (now += 1000))).toEqual([]); // 0.5 ATR away: grace starts
    expect(tracker.step("SOLUSDT", input(99.0), (now += 59_000))).toEqual([]);
    const [gone] = tracker.step("SOLUSDT", input(99.0), (now += 1000));
    expect(gone).toMatchObject({ type: "expired", row: { state: "expired" } });
    // the same side waits for the next 15m candle
    expect(tracker.step("SOLUSDT", input(99.5), (now += 1000))).toEqual([]);
    expect(tracker.step("SOLUSDT", input(99.5), T0 + 2 * TF15_MS + 1000)).toHaveLength(0); // forming is still T0+15m
    const next = ctx({ t: T0 + TF15_MS });
    expect(tracker.step("SOLUSDT", input(99.5, {}, next), T0 + 2 * TF15_MS + 2000)[0].type).toBe("raised");
  });

  test("no «Готовится» without consolidation or with a single touch", () => {
    const tracker = new BreakoutTracker();
    expect(tracker.step("A", input(99.5, {}, ctx({ consolidation: false })), T0 + TF15_MS + 1000)).toEqual([]);
    expect(tracker.step("B", input(99.5, {}, ctx({ touchesUp: 1 })), T0 + TF15_MS + 1000)).toEqual([]);
  });

  test("«Пробой» needs price > H_N + 0.1·ATR and RVOL ≥ 1.5; a close above with RVOL ≥ 1.5 confirms; held 2 candles", () => {
    const tracker = new BreakoutTracker();
    let now = T0 + TF15_MS + 5 * MIN;
    expect(tracker.step("A", input(100.3, { rvol: 1.4 }), now)).toEqual([]); // not enough volume
    expect(tracker.step("A", input(100.1, { rvol: 3 }), now)).toEqual([]); // inside the 0.1·ATR buffer
    const [raised] = tracker.step("A", input(100.3, { rvol: 1.6 }), (now += 1000));
    expect(raised.row).toMatchObject({ state: "breaking", level: 100, rvol: 1.6, overheated: false });
    expect(raised.type === "raised" && raised.signal).toMatchObject({ kind: "breakout15m", side: "long", state: "breaking", level: 100 });

    // the breakout candle closes above the level with RVOL 1.8: confirmed; the new context's H_N is higher, the level stays
    const closedT = T0 + TF15_MS;
    const after = ctx({ t: closedT, high: 100.6 });
    now = closedT + TF15_MS + 2000;
    const closing = { candle: { ...candle(closedT, 98, 100.5), closed: true }, rvol: 1.8 };
    const [confirmed] = tracker.step("A", input(100.4, { lastClosed: closing, rvol: 0.4 }, after), now);
    expect(confirmed).toMatchObject({ type: "state", row: { state: "confirmed", level: 100, rvol: 1.8, id: raised.row.id } });
    // later seconds keep the confirming candle's RVOL, and the level
    expect(tracker.step("A", input(100.8, { lastClosed: closing, rvol: 0.9 }, after), (now += 60_000))).toEqual([]);
    expect(tracker.rows()[0]).toMatchObject({ state: "confirmed", rvol: 1.8, level: 100 });
    // held for two 15m candles after the confirming close, counted in candles (not by the wall clock)
    const later = closedT + 3 * TF15_MS;
    expect(tracker.step("A", input(101, {}, ctx({ t: closedT + TF15_MS })), later + 500)).toEqual([]); // that close is not in yet
    expect(tracker.step("A", input(101, {}, ctx({ t: closedT + 2 * TF15_MS })), later + 900)[0]).toMatchObject({ type: "expired" });
  });

  test("«Ложный пробой»: back below H_N − 0.25·ATR within 2 candles; shown 5 minutes", () => {
    const tracker = new BreakoutTracker();
    let now = T0 + TF15_MS + MIN;
    tracker.step("A", input(100.5, { rvol: 2 }), now);
    expect(tracker.step("A", input(99.6, { rvol: 2 }), (now += 1000))).toEqual([]); // 0.2 ATR below: not yet
    const [failed] = tracker.step("A", input(99.4, { rvol: 2 }), (now += 1000));
    expect(failed).toMatchObject({ type: "state", row: { state: "failed", distAtr: -0.3 } });
    expect(tracker.step("A", input(101, { rvol: 2 }), now + 5 * MIN - 1)).toEqual([]); // stays failed
    expect(tracker.step("A", input(101, { rvol: 2 }), now + 5 * MIN)[0].type).toBe("expired");
  });

  test("a break that is not confirmed within 2 candles fizzles out", () => {
    const tracker = new BreakoutTracker();
    const start = T0 + TF15_MS + MIN;
    tracker.step("A", input(100.5, { rvol: 2 }), start);
    const weak = { candle: { ...candle(T0 + TF15_MS, 98, 100.5), closed: true }, rvol: 1.2 };
    expect(tracker.step("A", input(100.5, { lastClosed: weak }, ctx({ t: T0 + TF15_MS })), T0 + 2 * TF15_MS + 1000)).toEqual([]);
    const [end] = tracker.step("A", input(100.5, {}, ctx({ t: T0 + 2 * TF15_MS })), T0 + 3 * TF15_MS);
    expect(end.type).toBe("expired");
  });

  test("a tick between the candle boundary and the close that confirms does not end the break", () => {
    const tracker = new BreakoutTracker();
    const breakT = T0 + TF15_MS;
    tracker.step("A", input(100.5, { rvol: 2 }), breakT + MIN);
    // first candle closes without enough volume; the second is forming
    const c1 = { candle: { ...candle(breakT, 98, 100.5), closed: true }, rvol: 1.2 };
    const ctx1 = ctx({ t: breakT });
    expect(tracker.step("A", input(100.6, { lastClosed: c1 }, ctx1), breakT + TF15_MS + 1000)).toEqual([]);
    // the wall clock is past the 2-candle window, but the close of the second candle has not arrived yet
    const windowEnd = breakT + 2 * TF15_MS;
    const stillForming = { ...input(100.7, { lastClosed: c1 }, ctx1), forming: candle(breakT + TF15_MS, 100.5, 100.7) };
    expect(tracker.step("A", stillForming, windowEnd + 300)).toEqual([]);
    // now it does, above the level with RVOL 1.9: confirmed
    const c2 = { candle: { ...candle(breakT + TF15_MS, 100.5, 100.7), closed: true }, rvol: 1.9 };
    const [confirmed] = tracker.step("A", input(100.7, { lastClosed: c2, forming: null }, ctx({ t: breakT + TF15_MS })), windowEnd + 700);
    expect(confirmed).toMatchObject({ type: "state", row: { state: "confirmed", rvol: 1.9 } });
  });

  test("short mirrors long on L_N with sells; «перегрет» when the body is above 3·ATR", () => {
    const tracker = new BreakoutTracker();
    const forming = candle(T0 + TF15_MS, 96.5, 89.7, { takerBuyQv: 200 }); // body 6.8 > 6 = 3·ATR
    const [raised] = tracker.step("A", input(89.7, { rvol: 2.5, forming }), T0 + TF15_MS + MIN);
    expect(raised.row).toMatchObject({ side: "short", state: "breaking", level: 90, distPct: 0.33, distAtr: 0.15, overheated: true });
    // sell share 0.8 → full taker term; trend: price below EMA50
    expect(raised.row.strength).toBe(breakoutStrength({ rvol: 2.5, squeeze: 0.8, touches: 2, oiChg3Pct: 1.5, takerShare: 0.8, trend: true }));
  });

  test("a symbol that leaves the Universe ends its rows", () => {
    const tracker = new BreakoutTracker();
    tracker.step("A", input(99.5), T0 + TF15_MS + 1000);
    expect(tracker.step("A", null, T0 + TF15_MS + 2000)).toMatchObject([{ type: "expired" }]);
    expect(tracker.rows()).toEqual([]);
  });
});

describe("restart: open Signals taken back from the journal", () => {
  test("a restored break keeps its id and state, raises nothing new and confirms as usual", () => {
    const first = new BreakoutTracker();
    const [raised] = first.step("A", input(100.5, { rvol: 2 }), T0 + TF15_MS + MIN);
    if (raised.type !== "raised") throw new Error("expected a raise");

    const tracker = new BreakoutTracker();
    const now = T0 + TF15_MS + 3 * MIN;
    tracker.restore([{ row: raised.row, memo: raised.memo }], now, 5 * MIN);
    expect(tracker.rows()).toEqual([raised.row]);
    // the symbol is not warm yet: the row waits instead of ending
    expect(tracker.step("A", null, now + 1000)).toEqual([]);
    // warm again: no new `raised`, and the close above the level confirms the same Signal
    expect(tracker.step("A", input(100.6, { rvol: 2 }), now + 60_000)).toEqual([]);
    const closing = { candle: { ...candle(T0 + TF15_MS, 98, 100.5), closed: true }, rvol: 1.8 };
    const [confirmed] = tracker.step("A", input(100.6, { lastClosed: closing }, ctx({ t: T0 + TF15_MS })), T0 + 2 * TF15_MS + 1000);
    expect(confirmed).toMatchObject({ type: "state", row: { id: raised.row.id, state: "confirmed", level: 100 } });
  });

  test("a restored break after a long downtime is not confirmed by a candle after its 2-candle window", () => {
    const first = new BreakoutTracker();
    const [raised] = first.step("A", input(100.5, { rvol: 2 }), T0 + TF15_MS + MIN);
    if (raised.type !== "raised") throw new Error("expected a raise");
    const tracker = new BreakoutTracker();
    const back = T0 + 5 * TF15_MS;
    tracker.restore([{ row: raised.row, memo: raised.memo }], back, 5 * MIN);
    // the first warm step sees a close above the level, but 3 candles after the break: the break had fizzled
    const late = { candle: { ...candle(T0 + 4 * TF15_MS, 100, 101), closed: true }, rvol: 3 };
    const [end] = tracker.step("A", input(101, { lastClosed: late }, ctx({ t: T0 + 4 * TF15_MS })), back + 1000);
    expect(end.type).toBe("expired");
  });

  test("a restored row whose symbol does not come back ends after the wait", () => {
    const first = new BreakoutTracker();
    const [raised] = first.step("A", input(99.5), T0 + TF15_MS + MIN);
    if (raised.type !== "raised") throw new Error("expected a raise");
    const tracker = new BreakoutTracker();
    tracker.restore([{ row: raised.row, memo: raised.memo }], T0 + TF15_MS + 2 * MIN, 5 * MIN);
    expect(tracker.step("A", null, T0 + TF15_MS + 6 * MIN)).toEqual([]);
    expect(tracker.step("A", null, T0 + TF15_MS + 7 * MIN)).toMatchObject([{ type: "expired" }]);
  });
});
