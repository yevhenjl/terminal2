import type { SeriesAttachedParameter, Time } from "lightweight-charts";
import { expect, test, vi } from "vitest";
import type { ImpulsePullback } from "./impulse-pullback";
import { PullbackPrimitive } from "./pullback-primitive";

const M5 = 300_000;
const NOW = Math.floor(1_800_000_000_000 / M5) * M5;
const grid: ImpulsePullback = {
  up: true, a: { t: NOW - 20 * M5, price: 100 }, b: { t: NOW - 10 * M5 + 120_000, price: 200 },
  now: { t: NOW, price: 150 },
  levels: [{ k: 0.382, price: 161.8 }, { k: 0.5, price: 150 }, { k: 0.618, price: 138.2 }],
};
// 1000 px wide, 10 px a candle, the newest one at x = 900; a price is 1 px
function attached() {
  const primitive = new PullbackPrimitive(() => ({ t: NOW, tfMs: M5 }));
  const requestUpdate = vi.fn();
  primitive.attached({
    chart: { timeScale: () => ({ width: () => 1000, timeToIndex: () => 300, logicalToCoordinate: (i: number) => 900 + (i - 300) * 10 }) },
    series: { priceToCoordinate: (price: number) => 500 - price }, requestUpdate,
  } as unknown as SeriesAttachedParameter<Time>);
  return { primitive, requestUpdate };
}

test("a level is under the pointer from the candle of the Impulse's end to the right edge", () => {
  const { primitive } = attached();
  expect(primitive.hitTest(900, 350)).toBeNull();
  primitive.setGrid(grid);
  expect(primitive.hitTest(800, 350)).toMatchObject({ externalId: "pullback|0.5" }); // 10 candles back, whatever its minute
  expect(primitive.hitTest(795, 350)).toBeNull();
  expect(primitive.hitTest(1000, 341)).toMatchObject({ externalId: "pullback|0.382" });
  expect(primitive.hitTest(900, 345)).toMatchObject({ externalId: "pullback|0.5" });
  expect(primitive.labelOf("pullback|0.5")).toBe("Откат импульса 0.5: 150");
  expect(primitive.labelOf("sloping|x")).toBeUndefined();
  primitive.setGrid("none");
  expect(primitive.hitTest(900, 350)).toBeNull();
  expect(primitive.paneViews()[0].renderer()).not.toBeNull(); // it says that there is no Impulse
  primitive.setGrid(null);
  expect(primitive.paneViews()[0].renderer()).toBeNull();
});

test("the end of the move and its beginning are lines of their own, named with their price", () => {
  const { primitive } = attached();
  primitive.setGrid(grid);
  expect(primitive.hitTest(900, 300)).toMatchObject({ externalId: "pullback|end" }); // y = 500 − price
  expect(primitive.hitTest(900, 400)).toMatchObject({ externalId: "pullback|start" });
  expect(primitive.labelOf("pullback|end")).toBe("Откат импульса, вершина: 200");
  expect(primitive.labelOf("pullback|start")).toBe("Откат импульса, начало хода: 100");
  primitive.setGrid({ ...grid, up: false, a: { ...grid.a, price: 200 }, b: { ...grid.b, price: 100 } });
  expect(primitive.labelOf("pullback|end")).toBe("Откат импульса, дно: 100");
});

test("the same grid again redraws nothing", () => {
  const { primitive, requestUpdate } = attached();
  primitive.setGrid(grid);
  primitive.setGrid({ ...grid });
  expect(requestUpdate).toHaveBeenCalledTimes(1);
  primitive.setGrid({ ...grid, b: { ...grid.b, price: 201 } });
  expect(requestUpdate).toHaveBeenCalledTimes(2);
});
