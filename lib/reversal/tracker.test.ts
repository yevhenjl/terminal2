import { expect, test } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import type { ReversalRow } from "./events";
import { atr5 } from "./leg";
import { candlesAt, MIN, priceAt, PUMP_AT, type Shape } from "./testing/pump-fade";
import { ReversalTracker, type ReversalChange, type ReversalInput } from "./tracker";

type Line = { at: number } & ReversalChange;

/** The tracker over the pump-and-fade fixture, once a second like the server. */
class Run {
  readonly tracker = new ReversalTracker();
  readonly lines: Line[] = [];
  /** Minutes since the pump began. */
  now = 0;
  followed = true;

  constructor(readonly shape: Shape = {}, public over: (now: number) => Partial<ReversalInput> | null = () => ({})) {}

  input(ms: number): ReversalInput | null {
    const over = this.over(this.now);
    if (!over) return null;
    const m5 = candlesAt(ms, 5, 130, this.shape);
    // like the server: 1m candles come with «Истощение»
    const state = this.row()?.state;
    const candles1m = state === "exhaustion" || state === "trigger" ? candlesAt(ms, 1, 650, this.shape) : null;
    return {
      closed5m: m5.closed, forming5m: m5.forming, price: priceAt(ms, this.shape), impulse: null, oneMinute: candles1m ? "ok" : "none", candles1m,
      levels: null, liquidations: { long: 0, short: 0 }, cascadeUsdt: 100_000, funding8hPct: null, btcChg15mPct: 0, oiChangeSince: () => null,
      spreadBps: 2, tickSize: "0.01", riskUsdt: 10, ...over,
    };
  }

  row(): ReversalRow | null {
    return this.tracker.row("XUSDT");
  }

  to(minute: number, stepSec = 1): this {
    for (; this.now < minute - 1e-9; this.now = Math.round((this.now + stepSec / 60) * 6000) / 6000) {
      const ms = PUMP_AT + Math.round(this.now * 60) * 1000;
      this.push(this.tracker.step("XUSDT", this.input(ms), this.followed, ms));
    }
    return this;
  }

  price(p: number): void {
    this.push(this.tracker.onPrice("XUSDT", p, PUMP_AT + Math.round(this.now * 60) * 1000));
  }

  /** «minute state», one entry per change. */
  story(): string[] {
    return this.lines.flatMap((l) => (l.type === "announce" ? [] : [`${l.at.toFixed(2)} ${l.type === "ended" ? l.outcome : l.row.state}`]));
  }

  private push(changes: ReversalChange[]): void {
    for (const c of changes) this.lines.push({ at: this.now, ...c });
  }
}

test("a pump and its fade: Trend Alive with the leg, Exhaustion when the first candle after the top closes, Trigger on the break", () => {
  const run = new Run().to(25);
  // the leg is 3·ATR₅ in the first seconds of the second candle; minute 19 closes the candle after the top with takers
  // selling; minute 23 closes at 104.80, below the higher low of 105.05
  expect(run.story()).toEqual(["5.02 trendAlive", "20.00 exhaustion", "24.00 trigger"]);
  const row = run.row()!;
  expect(row).toMatchObject({ side: "short", a: { t: PUMP_AT, price: 99.9 }, b: { t: PUMP_AT + 10 * MIN, price: 106 }, level: 105.05, calibrated: false });
  expect(row.since).toBe(PUMP_AT + 5 * MIN + 1000);

  // the plan, by hand: ATR₅ at the close of the candle of minutes 15 to 19
  const atr = atr5(candlesAt(PUMP_AT + 24 * MIN, 5, 130).closed)!;
  expect(atr).toBeCloseTo(0.673, 3);
  expect(row.plan!.entry).toBe(104.8);
  expect(row.plan!.sl).toBeCloseTo(106.17, 9); // 106 + 0.25 · 0.673 = 106.168
  // TP1: the VWAP from A is a tick nearer than Fib 0.382 (106 − 0.382 · 6.1 = 103.67)
  const sinceA = candlesAt(PUMP_AT + 24 * MIN, 1, 24).closed;
  const vwap = sinceA.reduce((s, k) => s + ((k.h + k.l + k.c) / 3) * k.v, 0) / sinceA.reduce((s, k) => s + k.v, 0);
  expect(vwap).toBeCloseTo(103.68, 2);
  expect(row.plan!.tp).toEqual([103.68, 102.95, 102.23]);
  const costs = 0.0014 * 104.8;
  expect(row.plan!.sizeQty).toBeCloseTo(10 / (1.37 + costs), 6);
  expect(row.plan!.rrNet[0]).toBeCloseTo((1.12 - costs) / (1.37 + costs), 6);
  expect(row.reasons.slice(0, 2)).toEqual(["стоп слишком широкий", "не окупает издержки"]);
});

test("a drop and its bounce: the same minutes, a long plan", () => {
  const run = new Run({ down: true }).to(25);
  expect(run.story()).toEqual(["5.02 trendAlive", "20.00 exhaustion", "24.00 trigger"]);
  expect(run.row()).toMatchObject({ side: "long", level: 94.95, b: { price: 94 }, plan: { side: "long", entry: 95.2 } });
  expect(run.row()!.plan!.sl).toBeCloseTo(93.83, 9);
  expect(run.row()!.plan!.tp.map((p) => Number(p.toFixed(6)))).toEqual([96.32, 97.05, 97.77]);
});

test("H23's moment comes once, with the level as soon as the 1m candles are in", () => {
  const run = new Run().to(24);
  const told = run.lines.filter((l) => l.type === "announce");
  expect(told).toHaveLength(1);
  expect(told[0].at).toBeLessThan(20.1);
  expect(told[0].row.level).toBe(105.05);
  // without them it does not wait longer than 10 s
  const blind = new Run({}, () => ({ candles1m: null, oneMinute: "none" })).to(24);
  expect(blind.lines.filter((l) => l.type === "announce").map((l) => [Number(l.at.toFixed(2)), l.row.level])).toEqual([[20.17, null]]);
});

test("without 1m candles there is no Trigger, and 30 minutes later the Setup is cancelled", () => {
  // the fade itself is a move the other way from minute 27 on: the price stands still here
  const still = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i + 20, [105.5, 105.55, 105.45, 105.5, 40, 0.4] as [number, number, number, number, number, number]]));
  const run = new Run({ replace: still }, () => ({ candles1m: null, oneMinute: "none" })).to(56);
  expect(run.story()).toEqual(["5.02 trendAlive", "20.00 exhaustion", "50.00 cancelled"]);
  expect(run.row()).toBeNull(); // shown for 5 minutes
});

test("OI that grows with the price and the CVD keeps the trend alive whatever E says", () => {
  // B is made in minute 14; until minute 20 it is in one of the last two candles
  const fed = new Run({}, () => ({ oiChangeSince: () => 2, impulse: null }));
  // the takers go on buying after the top
  fed.shape.replace = { 15: [105.7, 105.8, 105.3, 105.35, 60, 0.9], 16: [105.35, 105.4, 105.05, 105.1, 60, 0.9] };
  expect(fed.to(19).story()).toEqual(["5.02 trendAlive"]);
});

test("a new high after the Trigger by more than 0.2·ATR₅ cancels the plan at the very trade; less does not", () => {
  const run = new Run().to(24.5);
  expect(run.row()!.state).toBe("trigger");
  run.price(106.13); // 0.2 · 0.673 = 0.1346
  expect(run.row()!.state).toBe("trigger");
  run.price(106.14);
  expect(run.row()).toMatchObject({ state: "cancelled", b: { price: 106.14 }, plan: { entry: 104.8 } });
  expect(run.story().at(-1)).toBe("24.50 cancelled");
});

test("a new high in a candle the trades' stream missed cancels it too", () => {
  const run = new Run({ replace: { 26: [104.65, 106.3, 104.2, 104.25, 60, 0.36] } });
  run.to(26);
  expect(run.row()!.state).toBe("trigger");
  // the price is only seen every 50 s, the wick is in the candle
  run.to(27.5, 50);
  expect(run.story().at(-1)).toMatch(/cancelled$/);
});

test("the same leg starts again only after a minute and a new extreme", () => {
  const run = new Run().to(24.5);
  run.price(106.2);
  run.to(27); // from minute 27 on the fade is a move of its own
  expect(run.story().filter((s) => s.endsWith("trendAlive"))).toHaveLength(1);
  expect(run.row()!.state).toBe("cancelled");

  const again = new Run({ replace: { 26: [104.65, 106.5, 104.6, 106.45, 60, 0.7] } }).to(24.5);
  again.price(106.2);
  again.to(27);
  expect(again.story().filter((s) => s.endsWith("trendAlive"))).toHaveLength(2);
  expect(again.row()).toMatchObject({ side: "short", a: { price: 99.9 }, b: { price: 106.5 } });
});

test("a plan ends at TP3", () => {
  const run = new Run().to(38);
  expect(run.story()[3]).toMatch(/^36\.\d\d tp3$/); // minute 36 goes down to 102.15
});

test("after TP1 the rest leaves at break-even, once the price is back at the entry less the costs", () => {
  const run = new Run().to(24.5);
  run.price(103.66); // TP1 103.67
  run.price(104.6); // break-even is 104.80 − 0.0014 · 104.80 = 104.653
  expect(run.row()!.state).toBe("trigger");
  run.price(104.66);
  expect(run.story().at(-1)).toBe("24.50 breakEven");
});

test("the time stop: no TP1 within 6 candles", () => {
  const still = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i + 25, [104.6, 104.65, 104.55, 104.6, 40, 0.4] as [number, number, number, number, number, number]]));
  const run = new Run({ replace: still }).to(55);
  expect(run.story().at(3)).toBe("54.00 timeStop");
});

test("a symbol nobody follows keeps its Setup for 5 minutes, a plan until its end", () => {
  const waiting = new Run().to(20.5);
  waiting.followed = false;
  waiting.over = () => ({ candles1m: null });
  waiting.to(25.4);
  expect(waiting.row()!.state).toBe("exhaustion");
  waiting.to(26);
  expect(waiting.story().at(-1)).toMatch(/^25\.\d\d dropped$/);

  const planned = new Run().to(24.5);
  planned.followed = false;
  expect(planned.to(38).story().at(-1)).toMatch(/tp3$/);
});

test("a gap in the data waits: the Setup goes on when it comes back within 5 minutes", () => {
  const run = new Run().to(20.5);
  run.over = () => null;
  run.to(22);
  run.over = () => ({});
  expect(run.to(25).story().at(-1)).toBe("24.00 trigger");
});

test("a restart takes an open plan back and starts no second Setup for a leg that is over", () => {
  const before = new Run().to(24.5);
  const last = before.lines.findLast((l) => l.type === "state")!;
  const after = new Run();
  after.now = 24.6;
  after.tracker.restore([{ row: last.row, memo: last.memo }], PUMP_AT + 24.6 * MIN);
  expect(after.row()).toEqual(before.row());
  after.to(25);
  expect(after.row()!.id).toBe(before.row()!.id);
  after.price(106.2);
  expect(after.row()!.state).toBe("cancelled");

  const cancelled = after.lines.findLast((l) => l.type === "state")!;
  const third = new Run();
  third.now = 25;
  third.tracker.restore([{ row: cancelled.row, memo: cancelled.memo }], PUMP_AT + 25 * MIN);
  expect(third.to(29).story()).toEqual([]);
});

test("a component without data is listed, and its weight goes to the others", () => {
  const run = new Run({}, () => ({ btcChg15mPct: null })).to(20.5);
  expect(run.row()!.noData).toEqual(["oiFunding", "level", "btc"]);
  const { components, e } = run.row()!;
  const { weights } = DEFAULTS.reversal;
  const known = Object.entries(components) as [keyof typeof weights, number][];
  const total = known.reduce((s, [key]) => s + weights[key], 0);
  expect(e).toBeCloseTo((known.reduce((s, [key, v]) => s + weights[key] * v, 0) / total) * 100, 1);
});

test("the short-liquidation cascade at the top counts once it has died away", () => {
  const cascade = (now: number) => ({ liquidations: { long: 0, short: now >= 14.5 && now < 15.5 ? 300_000 : 10_000 } });
  const run = new Run({}, cascade).to(15.4);
  expect(run.row()!.components.liq).toBe(0);
  expect(run.to(16).row()!.components.liq).toBe(1);
  expect(new Run({}, () => ({})).to(16).row()!.components.liq).toBe(0);
});
