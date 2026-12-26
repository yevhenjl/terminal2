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
      spreadBps: 2, tickSize: "0.01", riskUsdt: 10, takerFeeBps: 5, ...over,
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
    return this.lines.flatMap((l) => (l.type === "announce" || l.type === "tp1" ? [] : [`${l.at.toFixed(2)} ${l.type === "ended" ? l.outcome : l.row.state}`]));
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
  expect(row).toMatchObject({ side: "short", a: { t: PUMP_AT, price: 99.9 }, b: { t: PUMP_AT + 10 * MIN, price: 106 }, level: 105.05, trigger: "break", calibrated: false });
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
  // for «Проверка» on the page: 14 minutes of the fixture before the Trigger
  expect(row.plan!.atr1m).toBeGreaterThan(0.1);
  expect(row.plan!.atr1m).toBeLessThan(1);
  const costs = 0.0014 * 104.8;
  expect(row.plan!.sizeQty).toBeCloseTo(10 / (1.37 + costs), 6);
  expect(row.plan!.rrNet[0]).toBeCloseTo((1.12 - costs) / (1.37 + costs), 6);
  expect(row.reasons.slice(0, 2)).toEqual(["стоп слишком широкий", "не окупает издержки"]);
});

test("a Trigger by a sweep at the top (H22) says so: its close broke no `level`", () => {
  const run = new Run({}, () => ({ levels: { ph: 105.6, pl: null, zones: [] } as unknown as ReversalInput["levels"] })).to(21);
  expect(run.row()).toMatchObject({ state: "trigger", trigger: "sweep" });
  expect(run.row()!.plan!.entry).toBeGreaterThan(run.row()!.level!); // short: above the level a break would need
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
  // PDH at the top, a liquidation cascade that died away, and a 1m CVD that fell before the top: E is above 60, while the 5m
  // candles still have the CVD at its high
  const { closed } = candlesAt(PUMP_AT + 15 * MIN, 1, 650);
  const sold = closed.map((k) => (k.t === PUMP_AT + 13 * MIN ? { ...k, qv: 1_000_000, takerBuyQv: 0 } : k));
  const at = (oi: number) => new Run({}, (now) => ({
    oiChangeSince: () => oi, levels: { zones: [], ph: 106.1, pl: null }, liquidations: { long: 0, short: now >= 14.5 && now < 15.5 ? 300_000 : 10_000 },
    ...(now >= 15 && { candles1m: { closed: sold, forming: null } }),
  })).to(19.9);
  const [fed, starved] = [at(2), at(0.5)];
  expect(fed.row()!.e).toBeGreaterThanOrEqual(DEFAULTS.reversal.exhaustionMin);
  expect(fed.row()!.state).toBe("trendAlive");
  expect(starved.row()!.e).toBeCloseTo(fed.row()!.e, 1);
  expect(starved.row()!.state).toBe("exhaustion");
});

test("a top in the first seconds of a 5m candle, before its minute is in, does not turn «Истощение» back for those seconds", () => {
  type Minute = [number, number, number, number, number, number];
  const still = Object.fromEntries([20, 21, 22, 23, 24].map((i) => [i, [105.5, 105.55, 105.45, 105.5, 40, 0.4] as Minute]));
  // at 25:00 the price is above 106 at once; the 1m candle of that minute comes 4 seconds later, as on Binance
  const shape: Shape = { replace: { ...still, 25: [106.1, 106.2, 106, 106.1, 40, 0.4] } };
  const run = new Run(shape, (now) => (now >= 25 && now < 25 + 4 / 60 ? { candles1m: candlesAt(PUMP_AT + 25 * MIN, 1, 650, shape) } : {})).to(25);
  const before = run.row()!;
  expect(before.state).toBe("exhaustion");
  run.to(25.05);
  expect(run.row()).toMatchObject({ state: "exhaustion", b: { t: PUMP_AT + 25 * MIN } });
  expect(Object.keys(run.row()!.components)).toEqual(Object.keys(before.components));
  expect(run.row()!.components.flow).toBe(before.components.flow);
  expect(run.to(25.2).story()).toEqual(["5.02 trendAlive", "20.00 exhaustion"]);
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
  // the fade is a leg of its own: its Setup has the row already, the plan and its reason stay beside it for 5 minutes
  expect(run.row()).toMatchObject({ side: "long", state: "trendAlive", tp1At: null });
  const at = run.lines.find((l) => l.type === "ended")!.at;
  expect(run.tracker.endedPlans()).toEqual([expect.objectContaining({ symbol: "XUSDT", outcome: "tp3", ts: PUMP_AT + at * MIN, plan: expect.objectContaining({ entry: 104.8 }) })]);
  expect(run.to(at + 4.9).tracker.endedPlans()).toHaveLength(1);
  expect(run.to(at + 5.1).tracker.endedPlans()).toEqual([]);
});

test("after TP1 the rest leaves at break-even, once the price is back at the entry less the costs", () => {
  const run = new Run().to(24.5);
  run.price(103.66); // TP1 103.67
  run.price(104.6); // break-even is 104.80 − 0.0014 · 104.80 = 104.653
  expect(run.row()).toMatchObject({ state: "trigger", tp1At: PUMP_AT + 24.5 * MIN });
  run.price(104.66);
  expect(run.story().at(-1)).toBe("24.50 breakEven");
});

test("the time stop: no TP1 within 6 candles", () => {
  const still = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i + 25, [104.6, 104.65, 104.55, 104.6, 40, 0.4] as [number, number, number, number, number, number]]));
  const run = new Run({ replace: still }).to(55);
  expect(run.story().at(3)).toBe("54.00 timeStop");
  expect(run.tracker.endedPlans()).toMatchObject([{ outcome: "timeStop" }]);
});

test("a symbol nobody follows keeps its Setup for 5 minutes, a plan until its end", () => {
  const waiting = new Run().to(20.5);
  waiting.followed = false;
  waiting.over = () => ({ candles1m: null });
  waiting.to(25.4);
  expect(waiting.row()!.state).toBe("exhaustion");
  waiting.to(26);
  expect(waiting.story().at(-1)).toMatch(/^25\.\d\d dropped$/);
  expect(waiting.tracker.endedPlans()).toEqual([]); // there was no plan

  const planned = new Run().to(24.5);
  planned.followed = false;
  expect(planned.to(38).story().at(-1)).toMatch(/tp3$/);
});

test("a plan without data for 5 minutes ends, and says so", () => {
  const run = new Run().to(24.5);
  run.over = () => null;
  run.to(30);
  expect(run.row()).toBeNull();
  expect(run.tracker.symbols()).toEqual(["XUSDT"]);
  expect(run.tracker.endedPlans()).toMatchObject([{ outcome: "dropped" }]);
  run.to(35);
  expect(run.tracker.symbols()).toEqual([]);
});

test("a cancelled plan is a row, not an ended plan", () => {
  const run = new Run().to(24.5);
  run.price(106.2);
  expect(run.tracker.endedPlans()).toEqual([]);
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

test("a restart in Trend Alive finds the real top, however many candles ago it was", () => {
  // the journal has the row of the first second: B is 102.10
  const first = new Run().to(5.1).lines[0];
  if (first.type !== "state") throw new Error("no state");
  expect(first.row.b.price).toBeLessThan(103);
  const run = new Run();
  run.now = 22;
  run.tracker.restore([{ row: first.row, memo: first.memo }], PUMP_AT + 22 * MIN);
  run.to(24.5);
  expect(run.row()).toMatchObject({ state: "trigger", b: { t: PUMP_AT + 10 * MIN, price: 106 } });
  expect(run.row()!.plan!.sl).toBeCloseTo(106.17, 9);
});

test("a close counts for 10 seconds: E that comes back later does not trigger with an old price", () => {
  const late = (sec: number) => new Run({}, (now) => (now >= 23.5 && now < 24 + sec / 60 ? { btcChg15mPct: 3, closed5m: candlesAt(PUMP_AT + 12 * MIN, 5, 130).closed } : {})).to(24.9);
  expect(late(5).row()!.state).toBe("trigger");
  expect(late(48).row()!.state).not.toBe("trigger");
});

test("a TP1 inside the costs does not end the plan at break-even", () => {
  // the VWAP from A a few cents below the entry
  const run = new Run().to(24.5);
  const { plan } = run.row()!;
  plan!.tp = [104.75, 102.95, 102.23];
  run.price(104.74);
  run.price(104.74);
  expect(run.row()!.state).toBe("trigger");
  run.price(104.6); // past the break-even of 104.653
  run.price(104.7);
  expect(run.story().at(-1)).toBe("24.50 breakEven");
});

test("TP1 taken before a restart, or in the minutes of it, is not forgotten", () => {
  const before = new Run().to(24.5);
  before.price(103.6);
  const last = before.lines.at(-1)!;
  expect(last).toMatchObject({ type: "tp1", row: { tp1At: expect.any(Number) } });
  const after = new Run();
  after.now = 24.6;
  if (last.type !== "tp1") throw new Error("no TP1");
  after.tracker.restore([{ row: last.row, memo: last.memo }], PUMP_AT + 24.6 * MIN);
  after.price(104.7);
  expect(after.story()).toEqual(["24.60 breakEven"]);

  // a wick to TP1 in the 5m candle of the Trigger, while the server was away
  const wick = { 25: [104.55, 104.75, 103.6, 104.6, 50, 0.46] as [number, number, number, number, number, number] };
  const planned = new Run({ replace: wick }).to(24.5);
  const open = planned.lines.findLast((l) => l.type === "state")!;
  const back = new Run({ replace: wick });
  back.now = 26.1;
  back.tracker.restore([{ row: open.row, memo: open.memo }], PUMP_AT + 26.1 * MIN);
  expect(back.to(26.2).lines.map((l) => l.type)).toContain("tp1");
});

test("H23 is not told again after a restart", () => {
  const before = new Run().to(21);
  const last = before.lines.at(-1)!;
  if (last.type !== "announce") throw new Error("no H23");
  const after = new Run();
  after.now = 21;
  after.tracker.restore([{ row: last.row, memo: last.memo }], PUMP_AT + 21 * MIN);
  expect(after.to(23).lines).toEqual([]);
});

test("an earlier, larger cascade does not hide the one at the top", () => {
  const run = new Run({}, (now) => ({ liquidations: { long: 0, short: now >= 6 && now < 7 ? 400_000 : now >= 14.5 && now < 15.5 ? 300_000 : 0 } }));
  expect(run.to(16).row()!.components.liq).toBe(1);
});

test("a Setup does not begin on a top older than 15 minutes", () => {
  const late = new Run();
  late.over = (now) => (now < 25 ? null : { impulse: null });
  // minute 14 made the top; the drop after it is not 3·ATR₅ yet
  const still = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i + 20, [105.4, 105.45, 105.35, 105.4, 40, 0.4] as [number, number, number, number, number, number]]));
  late.shape.replace = still;
  expect(late.to(26).story()).toHaveLength(2); // the candle of the top closed at 15: in time
  const later = new Run({ replace: still }, (now) => (now < 30.1 ? null : {}));
  expect(later.to(40).story()).toEqual([]);
});

test("components that are late after a restart do not make an «Истощение», nor end one; the same E with all of them in does", () => {
  const LEVELS = { zones: [], ph: 200, pl: null };
  // nothing at the top but the stretch and the volume: the other components are known and give nothing
  const known = (): Partial<ReversalInput> => ({ levels: LEVELS, oiChangeSince: () => 0, btcChg15mPct: 3 });
  const late = (): Partial<ReversalInput> => ({ levels: null, oiChangeSince: () => null, btcChg15mPct: null });
  const before = new Run({}, known).to(21);
  const alive = before.row()!;
  expect(alive.state).toBe("trendAlive");
  expect(alive.e).toBeLessThan(60);

  const last = before.lines.findLast((l) => l.type === "state")!;
  const restart = (over: () => Partial<ReversalInput>) => {
    const after = new Run({}, over);
    after.now = 21;
    after.tracker.restore([{ row: { ...last.row, b: alive.b }, memo: { ...last.memo, oiLegPct: null } }], PUMP_AT + 21 * MIN);
    return after;
  };
  const after = restart(late).to(21.5);
  expect(after.row()!.e).toBeGreaterThanOrEqual(60); // of what is known
  expect(after.row()!.state).toBe("trendAlive");
  after.over = known;
  expect(after.to(21.6).story()).toEqual([]);

  // an «Истощение» that was there stays while they are missing
  const exhausted = new Run().to(21);
  const line = exhausted.lines.findLast((l) => l.type === "state")!;
  const weights = { ...DEFAULTS.reversal.weights, vwap: 5 };
  const weak = new Run({}, () => ({ ...late(), weights, closed5m: candlesAt(PUMP_AT + 15 * MIN, 5, 130).closed }));
  weak.now = 21;
  weak.tracker.restore([{ row: line.row, memo: line.memo }], PUMP_AT + 21 * MIN);
  weak.to(21.5);
  expect(weak.row()!.e).toBeLessThan(40);
  expect(weak.row()!.state).toBe("exhaustion");
});

test("a trend that the late OI may feed is not exhausted after a restart either", () => {
  const { closed } = candlesAt(PUMP_AT + 15 * MIN, 1, 650);
  const sold = closed.map((k) => (k.t === PUMP_AT + 13 * MIN ? { ...k, qv: 1_000_000, takerBuyQv: 0 } : k));
  // as in the test of the fed trend above: E is over 60, the 5m CVD at its high
  const over = (oi: number | null) => (now: number): Partial<ReversalInput> => ({
    oiChangeSince: () => oi, levels: { zones: [], ph: 106.1, pl: null }, liquidations: { long: 0, short: now >= 14.5 && now < 15.5 ? 300_000 : 10_000 },
    ...(now >= 15 && { candles1m: { closed: sold, forming: null } }),
  });
  const last = new Run({}, over(2)).to(14).lines.findLast((l) => l.type === "state")!;
  const after = new Run({}, over(null));
  after.now = 14;
  after.tracker.restore([{ row: last.row, memo: { ...last.memo, oiLegPct: null } }], PUMP_AT + 14 * MIN);
  after.to(19.9);
  expect(after.row()!.e).toBeGreaterThanOrEqual(DEFAULTS.reversal.exhaustionMin);
  expect(after.story()).toEqual([]);
});

test("what is unknown of a top from before the start stays late after the 15 minutes, for a Setup that was not taken back too", () => {
  // the price stands still under the top
  const still = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i + 11, [105.5, 105.55, 105.45, 105.5, 40, 0.6] as [number, number, number, number, number, number]]));
  const at = (oi: number | null) => (): Partial<ReversalInput> => ({ levels: { zones: [], ph: 200, pl: null }, btcChg15mPct: 3, oiChangeSince: () => oi });
  const steady = new Run({ replace: still }, at(0)).to(40);
  expect(steady.story()).not.toContain("exhaustion");
  // the journal could not be read
  const lost = new Run({ replace: still }, at(null));
  lost.now = 17;
  lost.tracker.restore([], PUMP_AT + 17 * MIN);
  lost.to(36);
  expect(lost.row()).toMatchObject({ state: "trendAlive", noData: expect.arrayContaining(["oiFunding", "liq"]) });
  expect(lost.story()).toEqual(["17.00 trendAlive"]);
  // the OI alone: B comes after the start, and nobody knows what the OI did since A
  const later = new Run({ replace: { ...still, 18: [105.5, 106.2, 105.5, 106.1, 40, 0.6] } }, () => ({ ...at(null)(), weights: { ...DEFAULTS.reversal.weights, oiFunding: 60, level: 0, btc: 0 } }));
  later.now = 17;
  later.tracker.restore([], PUMP_AT + 17 * MIN);
  later.to(36);
  expect(later.row()).toMatchObject({ state: "trendAlive", noData: ["oiFunding"] });
  expect(later.row()!.e).toBeGreaterThanOrEqual(60);
});

test("a break while E is not sure is no Trigger, and neither is a later close below the level; a new break is", () => {
  const line = new Run().to(21).lines.findLast((l) => l.type === "state")!;
  const restarted = (shape: Shape) => {
    // BTC's change comes three and a half minutes after the start
    const run = new Run(shape, (now) => ({ btcChg15mPct: now < 24.5 ? null : 0, weights: { ...DEFAULTS.reversal.weights, btc: 45 } }));
    run.now = 21;
    run.tracker.restore([{ row: line.row, memo: line.memo }], PUMP_AT + 21 * MIN);
    return run;
  };
  const late = restarted({}).to(26.9);
  expect(late.row()).toMatchObject({ state: "exhaustion", level: 105.05 });
  // back above the level in minute 25, below it at the close of minute 26
  const back = restarted({ replace: { 25: [104.8, 105.3, 104.8, 105.2, 40, 0.4], 26: [105.2, 105.2, 104.5, 104.6, 40, 0.4] } }).to(27.1);
  expect(back.story()).toEqual(["27.00 trigger"]);
});
