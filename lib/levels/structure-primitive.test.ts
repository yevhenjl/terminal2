import type { SeriesAttachedParameter, Time } from "lightweight-charts";
import { expect, test, vi } from "vitest";
import type { StructureModel } from "./structure";
import { StructurePrimitive } from "./structure-primitive";

const M5 = 300_000;
const NOW = 1_800_000_000_000;
// a chart 1000 px wide with 10 px a candle, the newest one at x = 900; a price is 1 px
function attached(levels: Partial<StructureModel>, tfMs = M5) {
  const requestUpdate = vi.fn();
  const primitive = new StructurePrimitive(() => ({ t: NOW, tfMs }));
  primitive.attached({
    chart: { timeScale: () => ({ width: () => 1000, timeToIndex: () => 300, logicalToCoordinate: (i: number) => 900 + (i - 300) * 10 }) },
    series: { priceToCoordinate: (price: number) => 500 - price }, requestUpdate,
  } as unknown as SeriesAttachedParameter<Time>);
  primitive.setLevels({ equals: [], breaks: [], blocks: [], ...levels });
  const at = (x: number, y: number) => primitive.labelOf(primitive.hitTest(x, y)?.externalId);
  return { primitive, requestUpdate, at };
}
const equal = { key: "a", edge: "low" as const, price: 200, t: NOW - 30 * M5, swept: null };

test("equal lows run to the right edge, swept ones to the candle that took them", () => {
  const whole = attached({ equals: [equal] });
  expect([whole.at(600, 300), whole.at(1000, 304), whole.at(590, 300), whole.at(700, 310)]).toEqual(["EQL 200", "EQL 200", undefined, undefined]);
  const swept = attached({ equals: [{ ...equal, edge: "high", swept: { t: NOW - 10 * M5, at: NOW - 7 * M5, bos: null } }] });
  expect([swept.at(790, 300), swept.at(810, 300)]).toEqual(["EQH 200, снято", undefined]);
});

test("a break from its pivot to its candle; an Order Block answers at its edges, not inside", () => {
  const { at } = attached({
    breaks: [{ dir: -1, price: 150, from: NOW - 20 * M5, t: NOW - 10 * M5 }], blocks: [{ key: "b", edge: "low", lo: 60, hi: 100, t: NOW - 50 * M5 }],
  });
  expect([at(750, 350), at(690, 350), at(810, 350)]).toEqual(["BOS ▼", undefined, undefined]);
  expect([at(500, 400), at(990, 440), at(700, 420)]).toEqual(["Order Block 1ч 60–100", "Order Block 1ч 60–100", undefined]);
});

test("on an hourly chart a 15m moment stands on its hour; the same levels redraw nothing; off, there is nothing", () => {
  const { primitive, requestUpdate, at } = attached({ equals: [{ ...equal, t: NOW - 60 * 12 * M5 + 6 * M5 }] }, 12 * M5);
  expect([at(300, 300), at(290, 300)]).toEqual(["EQL 200", undefined]);
  expect(requestUpdate).toHaveBeenCalledTimes(1);
  primitive.setLevels({ equals: [{ ...equal, t: NOW - 60 * 12 * M5 + 6 * M5 }], breaks: [], blocks: [] });
  expect(requestUpdate).toHaveBeenCalledTimes(1);
  primitive.setLevels(null);
  expect(at(300, 300)).toBeUndefined();
  expect(requestUpdate).toHaveBeenCalledTimes(2);
});
