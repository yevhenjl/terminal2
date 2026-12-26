import type { SeriesAttachedParameter, Time } from "lightweight-charts";
import { expect, test } from "vitest";
import { replan, tradePlan } from "./plan";
import { isGrey, labelTops, lineText, PlanPrimitive } from "./plan-primitive";

const M5 = 300_000;
/** Short from 105 at minute 24, SL 106.15, TP 103.67 / 102.95 / 102.23. */
const plan = tradePlan({
  side: "short", entry: 105, entryT: 1_440_000, a: { t: 0, price: 99.9 }, b: { t: 600_000, price: 106 }, atr: 0.6, tickSize: "0.01", spreadBps: 2,
  anchoredVwap: null, sessionVwap: null, poc: null, zones: [], riskUsdt: 10, takerFeeBps: 5,
})!;

/** A chart of 5m candles from 0 on, 10 px each and 1000 px wide; 100 px a dollar, 110 at the top. */
function attached() {
  const primitive = new PlanPrimitive();
  primitive.attached({
    chart: { timeScale: () => ({ width: () => 1000, timeToIndex: (t: number) => Math.round((t * 1000) / M5), logicalToCoordinate: (i: number) => i * 10 }) },
    series: { priceToCoordinate: (p: number) => (110 - p) * 100, priceFormatter: () => ({ format: (p: number) => p.toFixed(2) }) },
    requestUpdate: () => {},
  } as unknown as SeriesAttachedParameter<Time>);
  return primitive;
}

test("the text of a line: price, distance from the entry, R after costs", () => {
  const format = (p: number) => p.toFixed(2);
  expect(lineText(plan, "entry", format)).toBe("Вход 105.00");
  expect(lineText(plan, "sl", format)).toBe("SL 106.15 · +1.10% · −1R");
  expect(lineText(plan, "tp1", format)).toBe("TP1 103.67 · −1.27% · +0.91R");
});

test("labels that would cover each other are pushed away from the entry", () => {
  expect(labelTops(100, [140, 180, 220], true)).toEqual([132.5, 172.5, 212.5]);
  expect(labelTops(100, [104, 104, 104], true)).toEqual([107.5, 122.5, 137.5]);
  expect(labelTops(100, [96], false)).toEqual([77.5]);
});

test("a plan that does not pay or has a wide stop is grey", () => {
  expect(isGrey(plan)).toBe(true); // TP1 at 0.91R
  expect(isGrey(replan(plan, { sl: 105.5 }))).toBe(false);
  expect(isGrey(replan(plan, { sl: 106.3, tp: [100, 99, 98] }))).toBe(true);
});

test("a line is taken from the trigger candle on, the nearest one; a cancelled plan has none", () => {
  const primitive = attached();
  const frame = { plan, cancelled: false, trigger: null, candleMs: M5 };
  primitive.setFrame(frame);
  // minute 24 is in the candle of minutes 20 to 25, at 40 px
  expect(primitive.lineAt(39, 385)).toBeNull();
  expect(primitive.lineAt(40, 385)).toBe("sl");
  expect(primitive.lineAt(500, 388)).toBe("sl");
  expect(primitive.lineAt(500, 395)).toBeNull();
  expect(primitive.lineAt(500, 500)).toBeNull(); // the entry stays
  expect(primitive.lineAt(500, 633)).toBe("tp1");
  expect(primitive.lineAt(999, 385)).toBe("sl");
  expect(primitive.lineAt(1000, 385)).toBeNull(); // the price scale
  expect(primitive.levels().map((l) => [l.key, l.price, l.fromX])).toEqual([["plan|sl", 106.15, 40], ["plan|tp1", 103.67, 40], ["plan|tp2", 102.95, 40], ["plan|tp3", 102.23, 40]]);
  expect(primitive.priceAxisViews().map((v) => v.text())).toEqual(["106.15", "103.67", "102.95", "102.23"]);
  primitive.setFrame({ ...frame, cancelled: true });
  expect(primitive.lineAt(500, 385)).toBeNull();
  expect(primitive.levels()).toEqual([]);
  expect(primitive.priceAxisViews()).toEqual([]);
});

test("the scale takes the whole plan in, holds still during a drag, and leaves older candles alone", () => {
  const primitive = attached();
  const frame = { plan, cancelled: false, trigger: null, candleMs: M5 };
  primitive.setFrame(frame);
  expect(primitive.autoscaleInfo(0, 100)).toEqual({ priceRange: { minValue: 102.23, maxValue: 106.15 } });
  expect(primitive.autoscaleInfo(0, 3)).toBeNull();
  primitive.holdScale(true);
  primitive.setFrame({ ...frame, plan: replan(plan, { sl: 109 }) });
  expect(primitive.autoscaleInfo(0, 100)!.priceRange!.maxValue).toBe(106.15);
  primitive.holdScale(false);
  expect(primitive.autoscaleInfo(0, 100)!.priceRange!.maxValue).toBe(109);
});

test("in «Истощение» only the level to break, from the candle of the top on", () => {
  const primitive = attached();
  primitive.setFrame({ plan: null, cancelled: false, trigger: { price: 105.05, fromT: 600_000 }, candleMs: M5 });
  expect(primitive.levels()).toEqual([{ key: "plan|trigger", label: "слом структуры", price: 105.05, fromX: 20, textBox: undefined }]);
  expect(primitive.lineAt(500, 495)).toBeNull();
  expect(primitive.autoscaleInfo(0, 100)).toBeNull();
  expect(primitive.priceAxisViews().map((v) => v.text())).toEqual(["105.05"]);
});

test("the labels stand left of the trigger candle, clear of the column of other labels, and the lines reach them", () => {
  const primitive = attached();
  // minute 480 is the end of candle 95, at 950 px
  primitive.setFrame({ plan: { ...plan, entryT: 96 * M5 }, cancelled: false, trigger: null, candleMs: M5 });
  expect(primitive.levels()[0].fromX).toBe(944);
  expect(primitive.lineAt(945, 385)).toBe("sl");
  primitive.setLabelInset(250);
  expect(primitive.levels()[0].fromX).toBe(750);
  expect(primitive.lineAt(760, 385)).toBe("sl");
  expect(primitive.lineAt(740, 385)).toBeNull();
});

test("the manual calculator: the entry alone until the stop is there; a plan of long ago does not squeeze the scale", () => {
  const primitive = attached();
  primitive.setFrame({ plan: null, cancelled: false, trigger: null, entry: { price: 105, t: 1_440_000 }, manual: true, candleMs: M5 });
  expect(primitive.priceAxisViews().map((v) => v.text())).toEqual(["105.00"]);
  expect(primitive.lineAt(500, 500)).toBeNull();
  expect(primitive.levels()).toEqual([]);
  expect(primitive.autoscaleInfo(0, 100)).toBeNull();
  primitive.setFrame({ plan, cancelled: false, trigger: null, manual: true, candleMs: M5 });
  expect(primitive.lineAt(500, 385)).toBe("sl");
  expect(primitive.autoscaleInfo(4, 100)).not.toBeNull();
  expect(primitive.autoscaleInfo(5, 100)).toBeNull(); // its candle is left of the view
  primitive.setFrame({ plan, cancelled: false, trigger: null, candleMs: M5 });
  expect(primitive.autoscaleInfo(5, 100)).not.toBeNull();
});

test("the labels of a plan on an old candle begin right of its card, and end clear of the other labels", () => {
  const primitive = attached();
  const context = {
    save: () => {}, restore: () => {}, setLineDash: () => {}, beginPath: () => {}, moveTo: () => {}, lineTo: () => {}, stroke: () => {},
    fillRect: () => {}, fillText: () => {}, measureText: () => ({ width: 100 }),
  };
  const target = { useMediaCoordinateSpace: (draw: (scope: { context: typeof context }) => void) => draw({ context }) };
  const labelLeft = (): number | undefined => {
    for (const view of primitive.paneViews()) view.renderer()?.draw(target as never);
    return primitive.levels()[0].textBox?.left;
  };
  const frame = { plan, cancelled: false, trigger: null, candleMs: M5 };
  // the candle is at 40 px
  primitive.setFrame({ ...frame, manual: true });
  expect(labelLeft()).toBe(366);
  // at 450 px there is room left of it, but under the card
  primitive.setFrame({ ...frame, plan: { ...plan, entryT: 46 * M5 }, manual: true });
  expect(labelLeft()).toBe(456);
  primitive.setFrame(frame);
  expect(labelLeft()).toBe(366);
  // clear of the column of other labels on the right: they end 300 px before the edge
  primitive.setLabelInset(300);
  primitive.setFrame({ ...frame, plan: { ...plan, entryT: 55 * M5 } });
  expect(labelLeft()).toBe(500);
  // a narrow chart: the labels keep their room before the right edge
  primitive.setLabelInset(600);
  primitive.setFrame({ ...frame, manual: true });
  expect(labelLeft()).toBe(200);
});

test("one take: one line called TP, and the plan pays from 1R after costs on", () => {
  const at = (tp: number, sl = 105.5) => ({ ...replan(plan, { sl, tp: [tp, tp, tp] }), exit: "single" as const });
  const single = at(103.67);
  expect(lineText(single, "tp1", (p) => p.toFixed(2))).toBe("TP 103.67 · −1.27% · +1.83R");
  expect(isGrey(at(104.2))).toBe(false); // 1.008R: a TP2 would have to give 1.5R
  expect(isGrey(at(104.25))).toBe(true);
  const primitive = attached();
  primitive.setFrame({ plan: single, cancelled: false, trigger: null, candleMs: M5 });
  expect(primitive.levels().map((l) => [l.key, l.label])).toEqual([["plan|sl", "SL плана"], ["plan|tp1", "TP плана"]]);
  expect(primitive.priceAxisViews().map((v) => v.text())).toEqual(["105.50", "103.67"]);
});
