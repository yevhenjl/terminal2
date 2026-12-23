import { expect, test } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { candlesAt, MIN, priceAt, PUMP_AT, type Shape } from "@/lib/reversal/testing/pump-fade";
import { ReversalTracker, type StructureBreak } from "@/lib/reversal/tracker";
import { packMinutes, type SymbolHistory } from "./history";
import { replay } from "./replay";
import { ReversalReplay } from "./reversal-replay";
import { madeUpMinutes } from "./testing/market";

const W = DEFAULTS.reversal.weights;
const DAY = 1440;

const historyOf = (minutes: SymbolHistory["daily"]): SymbolHistory =>
  ({ symbol: "AUSDT", from: minutes[0].t, minutes: packMinutes(minutes), daily: [], oi: [], hourly: [], ratios: [] });

function replayed(history: SymbolHistory, weights = W) {
  const breaks: StructureBreak[] = [];
  const triggers: StructureBreak[] = [];
  replay(history, {
    impulse: true, breakout: false, impulseMode: "move",
    reversal: (oi) => new ReversalReplay(history, oi, null, { weights, takerFeeBps: 5, onBreak: (found) => breaks.push(found) }),
  }, (replayedEvent) => { if (replayedEvent.kind === "reversal") triggers.push(replayedEvent.event); });
  return { triggers, breaks };
}

/** The live state machine over the fixture, once a second, with what history does not have: nobody is liquidated, the rest is unknown. */
function live(shape: Shape): StructureBreak[] {
  const tracker = new ReversalTracker();
  const out: StructureBreak[] = [];
  for (let ts = PUMP_AT; ts < PUMP_AT + 60 * MIN; ts += 1000) {
    const state = tracker.row("AUSDT")?.state;
    const m5 = candlesAt(ts, 5, 130, shape);
    const loaded = state === "exhaustion" || state === "trigger";
    const changes = tracker.step("AUSDT", {
      closed5m: m5.closed, forming5m: m5.forming, price: priceAt(ts, shape), impulse: null, oneMinute: loaded ? "ok" : "none", candles1m: loaded ? candlesAt(ts, 1, 1500, shape) : null,
      levels: null, liquidations: { long: 0, short: 0 }, cascadeUsdt: null, funding8hPct: null, btcChg15mPct: null, oiChangeSince: () => null,
      spreadBps: null, tickSize: "0.01", riskUsdt: DEFAULTS.risk.usdt, takerFeeBps: 5,
    }, true, ts);
    for (const change of changes) if (change.type === "state" && change.row.state === "trigger" && change.row.plan) out.push({ ...change.row, plan: change.row.plan });
  }
  return out;
}

const essence = ({ ts, side, plan, b, e, components }: StructureBreak) =>
  ({ ts, side, b: b.price, e, components, entry: plan.entry, sl: plan.sl, tp: plan.tp, entryT: plan.entryT });

test.each<[string, Shape]>([["a pump and its fade", {}], ["a drop and its bounce", { down: true }]])("the Trigger of %s is the live one", (_, shape) => {
  const expected = live(shape);
  expect(expected).toHaveLength(1);
  const history = historyOf(candlesAt(PUMP_AT + 180 * MIN, 1, 3 * DAY, shape).closed);
  const { triggers, breaks } = replayed(history);
  expect(triggers.map(essence)).toEqual(expected.map(essence));
  // the watcher told the same break, with the same score
  expect(breaks.map(essence)).toContainEqual(essence(triggers[0]));
});

test("the weights of the run decide what becomes a Trigger, not what breaks", () => {
  const history = historyOf(candlesAt(PUMP_AT + 180 * MIN, 1, 3 * DAY).closed);
  const [{ components }] = replayed(history).triggers;
  const [lowest] = Object.entries(components).sort(([, a], [, b]) => a - b);
  expect(lowest[1]).toBeLessThan(0.6);
  const weights = Object.fromEntries(Object.keys(W).map((key) => [key, key === lowest[0] ? 100 : 0])) as typeof W;
  const other = replayed(history, weights);
  expect(other.triggers).toEqual([]);
  expect(other.breaks.map((found) => [found.ts, found.plan.entry])).toEqual(replayed(history).breaks.map((found) => [found.ts, found.plan.entry]));
});

test("the replay knows nothing of the minutes to come", () => {
  const minutes = madeUpMinutes(PUMP_AT, 5 * DAY, 9);
  const cut = 4 * DAY + 321;
  const end = minutes[cut - 1].t + MIN;
  const [whole, part] = [replayed(historyOf(minutes)), replayed(historyOf(minutes.slice(0, cut)))];
  const upTo = (list: StructureBreak[]) => list.filter(({ ts }) => ts < end);
  expect(part.breaks.length).toBeGreaterThan(20);
  expect(part.triggers.length).toBeGreaterThan(0);
  expect(upTo(part.triggers)).toEqual(upTo(whole.triggers));
  expect(upTo(part.breaks)).toEqual(upTo(whole.breaks));
});
