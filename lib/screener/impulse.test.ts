import { describe, expect, test } from "vitest";
import { heldCondition, ImpulseTracker, ImpulseWindow, impulseCondition, type ImpulseMetrics } from "./impulse";

const MIN = 60_000;
const T0 = 1_800_000_000_000;
const up = (movePct: number) => ({ side: "long" as const, movePct });
const down = (movePct: number) => ({ side: "short" as const, movePct });
const metrics = (m: Partial<ImpulseMetrics>): ImpulseMetrics => ({ upPct: 0, downPct: 0, rangePct: 0, minSec: 0, maxSec: 0, ...m });

describe("ImpulseWindow", () => {
  test("M↑₅ from the window's low, M↓₅ from its high, range between them", () => {
    const w = new ImpulseWindow();
    w.push(0, 100);
    w.push(100, 110);
    w.push(200, 95);
    w.push(300, 104.5);
    const m = w.metrics(104.5)!;
    expect(m.upPct).toBeCloseTo(10, 9); // 104.5 / 95
    expect(m.downPct).toBeCloseTo(-5, 9); // 104.5 / 110
    expect(m.rangePct).toBeCloseTo((110 / 95 - 1) * 100, 9);
    expect([m.minSec, m.maxSec]).toEqual([200, 100]);
  });

  test("the move is caught even when it starts in the middle of the window", () => {
    const w = new ImpulseWindow();
    for (let s = 0; s <= 240; s++) w.push(s, 100);
    for (let s = 241; s <= 300; s++) w.push(s, 100 + (s - 240) * 0.1); // +6% in the last minute
    expect(w.metrics(106)!.upPct).toBeCloseTo(6, 9);
  });
});

describe("impulseCondition", () => {
  test("±5% thresholds in the default mode; the larger move wins when both hold", () => {
    expect(impulseCondition(metrics({ upPct: 4.99 }), "move")).toBeNull();
    expect(impulseCondition(metrics({ upPct: 5 }), "move")).toEqual(up(5));
    expect(impulseCondition(metrics({ downPct: -5.5 }), "move")).toEqual(down(-5.5));
    expect(impulseCondition(metrics({ upPct: 6, downPct: -7 }), "move")).toEqual(down(-7));
  });

  test("«Волатильность»: the range counts even after the price came back; the later extreme gives the side", () => {
    const m = metrics({ upPct: 1, downPct: -4.5, rangePct: 5.8, minSec: 100, maxSec: 200 });
    expect(impulseCondition(m, "move")).toBeNull();
    expect(impulseCondition(m, "volatility")).toEqual(up(5.8));
    expect(impulseCondition({ ...m, minSec: 250 }, "volatility")).toEqual(down(-5.8));
  });
});

describe("heldCondition", () => {
  test("an active row holds down to 4% of its own side, so a price around 5% does not blink", () => {
    expect(heldCondition(metrics({ upPct: 4.2 }), "move", "long")).toEqual(up(4.2));
    expect(heldCondition(metrics({ upPct: 3.99 }), "move", "long")).toBeNull();
    expect(heldCondition(metrics({ upPct: 1, downPct: -4.8 }), "move", "long")).toBeNull();
    // the other side moved further, but this row is not of it
    expect(heldCondition(metrics({ upPct: 4.2, downPct: -4.8 }), "move", "long")).toEqual(up(4.2));
    expect(heldCondition(metrics({ rangePct: 4.5, minSec: 1, maxSec: 2 }), "volatility", "long")).toEqual(up(4.5));
    expect(heldCondition(metrics({ rangePct: 4.5, minSec: 2, maxSec: 1 }), "volatility", "long")).toBeNull();
  });
});

describe("ImpulseTracker", () => {
  test("4.5% hold an active row, and neither begin one nor wake a grey one", () => {
    const t = new ImpulseTracker();
    const at = (pct: number) => t.condition("X", metrics({ upPct: pct }), "move");
    expect(at(4.5)).toBeNull();
    t.step("X", at(5.5), null, T0);
    expect(at(4.5)).toEqual(up(4.5));
    t.step("X", at(3.9), null, T0 + 1000);
    expect(at(4.5)).toBeNull();
  });

  test("raises a Signal, keeps it active while the condition holds, then a 10 min tail, then removes it", () => {
    const t = new ImpulseTracker();
    const raised = t.step("SOLUSDT", up(5.2), 4.8, T0);
    expect(raised.map((e) => e.type)).toEqual(["raised"]);
    expect(raised[0].type === "raised" && raised[0].signal).toMatchObject({ kind: "impulse5m", side: "long", movePct: 5.2, ts: T0 });
    expect(t.step("SOLUSDT", up(6), 5.5, T0 + 1000)).toEqual([]); // still active, no event
    expect(t.rows()[0]).toMatchObject({ state: "active", m5Pct: 6, r5Pct: 5.5, since: T0 });

    const tail = t.step("SOLUSDT", null, 3, T0 + 2000);
    expect(tail.map((e) => [e.type, e.row.state])).toEqual([["state", "tail"]]);
    expect(t.rows()[0]).toMatchObject({ state: "tail", m5Pct: 6, tailSince: T0 + 2000 }); // numbers frozen

    expect(t.step("SOLUSDT", null, 0, T0 + 2000 + 10 * MIN - 1)).toEqual([]);
    const gone = t.step("SOLUSDT", null, 0, T0 + 2000 + 10 * MIN);
    expect(gone.map((e) => [e.type, e.row.state])).toEqual([["expired", "expired"]]);
    expect(t.rows()).toEqual([]);
  });

  test("back within 15 min, not 2.5 points further: the same Signal comes back without a new one", () => {
    const t = new ImpulseTracker();
    t.step("X", up(5.5), null, T0);
    t.step("X", null, null, T0 + MIN);
    const back = t.step("X", up(7.9), null, T0 + 5 * MIN);
    expect(back.map((e) => [e.type, e.row.state])).toEqual([["state", "active"]]);
    expect(t.rows()[0]).toMatchObject({ since: T0, m5Pct: 7.9 });

    // after the tail ran out, still within 15 min of the Signal: the row reappears, still no new Signal
    t.step("X", null, null, T0 + 6 * MIN);
    t.step("X", null, null, T0 + 16 * MIN); // the tail ran 10 min from 6 min
    expect(t.rows()).toHaveLength(0);
    const t2 = new ImpulseTracker();
    t2.step("X", up(5.5), null, T0);
    t2.step("X", null, null, T0 + 1000);
    t2.step("X", null, null, T0 + 1000 + 10 * MIN);
    expect(t2.rows()).toHaveLength(0);
    const reappears = t2.step("X", up(5.1), null, T0 + 12 * MIN);
    expect(reappears.map((e) => [e.type, e.row.state])).toEqual([["state", "active"]]);
    expect(t2.rows()[0].since).toBe(T0);
  });

  test("a new Signal no sooner than 15 min after the last one", () => {
    const t = new ImpulseTracker();
    t.step("X", up(5.5), null, T0);
    t.step("X", null, null, T0 + MIN);
    const again = t.step("X", up(5.5), null, T0 + 15 * MIN);
    // the old Signal (still in its tail) gets its last journal line before the new one is raised
    expect(again.map((e) => [e.type, e.row.since])).toEqual([["expired", T0], ["raised", T0 + 15 * MIN]]);
    expect(t.rows()[0].since).toBe(T0 + 15 * MIN);
  });

  test("+2.5 points beyond the last Signal raises a new one at once, even while active", () => {
    const t = new ImpulseTracker();
    t.step("X", up(5.2), null, T0);
    expect(t.step("X", up(7.69), null, T0 + 1000)).toEqual([]);
    const stepped = t.step("X", up(7.7), null, T0 + 2000);
    expect(stepped.map((e) => [e.type, e.row.state])).toEqual([["expired", "expired"], ["raised", "active"]]);
    expect(t.rows()).toHaveLength(1);
    // the next step is measured from the new Signal's move
    expect(t.step("X", up(10.1), null, T0 + 3000)).toEqual([]);
    expect(t.step("X", up(10.2), null, T0 + 4000).map((e) => e.type)).toEqual(["expired", "raised"]);
  });

  test("the other side is a new event: the row is replaced at once", () => {
    const t = new ImpulseTracker();
    t.step("X", up(6), null, T0);
    const flip = t.step("X", down(-5.1), null, T0 + 30_000);
    expect(flip.map((e) => [e.type, e.row.side])).toEqual([["expired", "long"], ["raised", "short"]]);
    expect(t.rows()).toMatchObject([{ side: "short", m5Pct: -5.1 }]);
  });

  test("short side: −2.5 points further counts as the step", () => {
    const t = new ImpulseTracker();
    t.step("X", down(-5), null, T0);
    expect(t.step("X", down(-7.5), null, T0 + 1000).map((e) => e.type)).toEqual(["expired", "raised"]);
  });

  test("symbols are independent", () => {
    const t = new ImpulseTracker();
    t.step("A", up(5), null, T0);
    expect(t.step("B", up(5), null, T0 + 1000).map((e) => e.type)).toEqual(["raised"]);
    expect(t.rows().map((r) => r.symbol).sort()).toEqual(["A", "B"]);
  });

  test("a symbol without a condition and without history costs nothing", () => {
    const t = new ImpulseTracker();
    expect(t.step("X", null, 1, T0)).toEqual([]);
    expect(t.rows()).toEqual([]);
  });

  test("every Signal ends with an `expired` line, whatever replaced it", () => {
    const t = new ImpulseTracker();
    const ids = new Set<string>();
    const ended = new Set<string>();
    const run = (events: ReturnType<ImpulseTracker["step"]>) => {
      for (const e of events) {
        ids.add(e.row.id);
        if (e.type === "expired") ended.add(e.row.id);
      }
    };
    run(t.step("X", up(5), null, T0)); // raised
    run(t.step("X", up(7.6), null, T0 + 1000)); // stepped
    run(t.step("X", down(-6), null, T0 + 2000)); // flipped
    run(t.step("X", null, null, T0 + 3000)); // tail
    run(t.step("X", null, null, T0 + 3000 + 10 * MIN)); // gone
    expect(ids.size).toBe(3);
    expect(ended).toEqual(ids);
  });

  test("forgets a symbol once its row is gone and the repeat window is over", () => {
    const t = new ImpulseTracker();
    t.step("X", up(5), null, T0);
    t.step("X", null, null, T0 + 1000);
    t.step("X", null, null, T0 + 1000 + 10 * MIN);
    expect(t.symbols()).toEqual(["X"]); // still remembers the Signal for the 15 min rule
    t.step("X", null, null, T0 + 15 * MIN);
    expect(t.symbols()).toEqual([]);
  });
});

describe("ImpulseTracker.restore: the journal's lines after a restart", () => {
  /** Runs `steps` on one tracker, the way the engine journals it, and gives its lines to a new one. */
  function restarted(run: (t: ImpulseTracker) => ReturnType<ImpulseTracker["step"]>) {
    const lines = run(new ImpulseTracker()).map((e) => ({ raised: e.type === "raised", row: e.row }));
    const t = new ImpulseTracker();
    t.restore(lines, T0 + MIN);
    t.release("X"); // the price window is filled
    return t;
  }

  test("a move that goes on is the same Signal: nothing is raised again", () => {
    const t = restarted((old) => old.step("X", up(5), null, T0));
    expect(t.rows()).toMatchObject([{ symbol: "X", state: "active", since: T0 }]);
    // a pause of the move, then it is back
    expect(t.step("X", null, null, T0 + MIN).map((e) => e.type)).toEqual(["state"]);
    expect(t.step("X", up(6), null, T0 + 2 * MIN)).toMatchObject([{ type: "state", row: { id: `impulse5m-X-long-${T0}`, state: "active", m5Pct: 6 } }]);
  });

  test("2.5 points further, the other side and 15 minutes later still raise", () => {
    const first = (old: ImpulseTracker) => old.step("X", up(5), null, T0);
    expect(restarted(first).step("X", up(7.5), null, T0 + MIN).map((e) => e.type)).toEqual(["expired", "raised"]);
    expect(restarted(first).step("X", down(-5), null, T0 + MIN).map((e) => e.type)).toEqual(["expired", "raised"]);
    const t = restarted(first);
    t.step("X", null, null, T0 + MIN);
    expect(t.step("X", up(5), null, T0 + 15 * MIN).map((e) => e.type)).toEqual(["expired", "raised"]);
  });

  test("the repeat rule counts from the last raise of the side, not from the first", () => {
    const t = restarted((old) => [...old.step("X", up(5), null, T0), ...old.step("X", up(8), null, T0 + MIN)]);
    expect(t.rows()).toMatchObject([{ since: T0 + MIN }]);
    expect(t.step("X", up(10), null, T0 + 2 * MIN)).toEqual([]);
    expect(t.step("X", up(10.5), null, T0 + 3 * MIN).map((e) => e.type)).toEqual(["expired", "raised"]);
  });

  test("a grey tail runs out at its own time, the end of a Signal brings no row back", () => {
    const tail = (old: ImpulseTracker) => [...old.step("X", up(5), null, T0), ...old.step("X", null, null, T0 + MIN)];
    const t = restarted(tail);
    expect(t.step("X", null, null, T0 + 11 * MIN - 1)).toEqual([]);
    expect(t.step("X", null, null, T0 + 11 * MIN).map((e) => e.type)).toEqual(["expired"]);

    const over = restarted((old) => [...tail(old), ...old.step("X", null, null, T0 + 11 * MIN)]);
    expect(over.rows()).toEqual([]);
    expect(over.step("X", up(5), null, T0 + 12 * MIN).map((e) => e.type)).toEqual(["state"]); // still the old Signal
  });

  test("an active row waits for its price window, at most the window's own 5 minutes", () => {
    const [raised] = new ImpulseTracker().step("X", up(5), null, T0);
    const restart = (at: number) => {
      const t = new ImpulseTracker();
      t.restore([{ raised: true, row: raised.row }], at);
      return t;
    };
    // the server is back 14 min 50 s after the raise, the window is filled 20 s later: still the same Signal
    const late = restart(T0 + 14 * MIN + 50_000);
    expect(late.step("X", null, null, T0 + 14 * MIN + 51_000)).toEqual([]);
    expect(late.step("X", up(6), null, T0 + 15 * MIN + 10_000)).toEqual([]);
    expect(late.rows()).toMatchObject([{ state: "active", since: T0, m5Pct: 6 }]);
    expect(late.step("X", null, null, T0 + 15 * MIN + 11_000)).toMatchObject([{ type: "state", row: { state: "tail" } }]);

    const released = restart(T0 + MIN);
    released.release("X");
    expect(released.step("X", null, null, T0 + MIN + 1000)).toMatchObject([{ type: "state", row: { state: "tail" } }]);

    const alone = restart(T0 + MIN);
    expect(alone.step("X", null, null, T0 + 6 * MIN - 1)).toEqual([]);
    expect(alone.step("X", null, null, T0 + 6 * MIN)).toMatchObject([{ type: "state", row: { state: "tail" } }]);
  });
});
