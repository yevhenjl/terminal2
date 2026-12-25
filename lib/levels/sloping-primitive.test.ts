import type { SeriesAttachedParameter, Time } from "lightweight-charts";
import { expect, test } from "vitest";
import type { SlopingLine } from "./sloping";
import { SlopingPrimitive } from "./sloping-primitive";

const M5 = 300_000;
const NOW = 1_800_000_000_000;
// a chart 1000 px wide with 10 px a candle, the newest one at x = 900; a price is 1 px
function attached(lines: SlopingLine[], tfMs = M5) {
  const primitive = new SlopingPrimitive(() => ({ t: NOW, tfMs }));
  primitive.attached({
    chart: { timeScale: () => ({ width: () => 1000, timeToIndex: () => 300, logicalToCoordinate: (i: number) => 900 + (i - 300) * 10 }) },
    series: { priceToCoordinate: (price: number) => 500 - price },
    requestUpdate: () => {},
  } as unknown as SeriesAttachedParameter<Time>);
  primitive.setLines(lines);
  return primitive;
}
const line = (over: Partial<SlopingLine> = {}): SlopingLine =>
  ({ key: "a", edge: "high", t1: NOW - 30 * M5, p1: 230, slope: -1 / M5, atr: 1, touches: 3, brokenAt: null, left: false, ...over });

test("the line runs from its first touch to the right edge, at the price of each candle", () => {
  const p = attached([line()]); // 230 at x = 600, 200 at the newest candle
  expect(p.at(600, 270)?.key).toBe("a");
  expect(p.at(900, 300)?.key).toBe("a");
  expect(p.at(1000, 310)?.key).toBe("a");
  expect(p.at(900, 310)).toBeNull();
  expect(p.at(590, 270)).toBeNull();
  expect(p.hitTest(900, 300)).toMatchObject({ externalId: "sloping|a" });
});

test("a first touch older than the loaded candles: the line comes in from the left edge", () => {
  const p = attached([line({ t1: NOW - 1000 * M5, p1: 1200 })]); // 200 at the newest candle, 290 at x = 0
  expect(p.at(0, 210)?.key).toBe("a");
  expect(p.at(900, 300)?.key).toBe("a");
});

test("the same line on another timeframe; of two near ones the nearer is meant", () => {
  const hourly = attached([line({ t1: NOW - 30 * 12 * M5, p1: 230, slope: -1 / (12 * M5) })], 12 * M5);
  expect(hourly.at(600, 270)?.key).toBe("a");
  const two = attached([line({ slope: 0, p1: 200 }), line({ key: "b", slope: 0, p1: 206 })]);
  expect([two.at(700, 298)?.key, two.at(700, 296)?.key]).toEqual(["a", "b"]);
});
