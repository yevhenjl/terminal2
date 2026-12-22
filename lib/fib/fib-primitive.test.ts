import { afterEach, describe, expect, it, vi } from "vitest";
import type { SeriesAttachedParameter, Time } from "lightweight-charts";
import { DEFAULTS } from "@/config/defaults";
import { FibPrimitive, anchorMarker, levelLabel, type FibGrid } from "./fib-primitive";
import { fibLevels } from "./levels";

const grid = (low = 100, high = 102): FibGrid => ({
  time: 1, index: 50, high, anchor: "auto",
  levels: fibLevels({ low, high, up: true }, "extension", DEFAULTS.fib.levels, "0.01"),
});

function attach(now: () => number) {
  const primitive = new FibPrimitive(now);
  const requestUpdate = vi.fn();
  const params = {
    requestUpdate,
    series: { priceFormatter: () => ({ format: (p: number) => p.toFixed(2) }), priceToCoordinate: (p: number) => 1000 - p },
    chart: { timeScale: () => ({ timeToCoordinate: () => 10 }) },
  } as unknown as SeriesAttachedParameter<Time>;
  primitive.attached(params);
  return { primitive, requestUpdate };
}

afterEach(() => vi.useRealTimers());

describe("FibPrimitive", () => {
  it("autoscales to every level up to 1.618 while shown, and not at all when hidden", () => {
    const { primitive } = attach(() => 0);
    expect(primitive.autoscaleInfo(0, 60)).toBeNull();
    primitive.setGrid(grid());
    expect(primitive.autoscaleInfo(0, 60)).toEqual({ priceRange: { minValue: 100, maxValue: 103.24 } });
    // an anchor left of the view still crosses it with its lines
    expect(primitive.autoscaleInfo(55, 70)).toEqual({ priceRange: { minValue: 100, maxValue: 103.24 } });
    // an anchor right of the view (scrolled back into history) does not stretch the scale
    expect(primitive.autoscaleInfo(0, 40)).toBeNull();
    primitive.setShown(false);
    expect(primitive.autoscaleInfo(0, 60)).toBeNull();
  });

  it("puts 1.414 and 1.618 on the price axis in the accent colour", () => {
    const { primitive } = attach(() => 0);
    expect(primitive.priceAxisViews()).toHaveLength(0);
    primitive.setGrid(grid());
    const views = primitive.priceAxisViews();
    expect(views.map((v) => v.text())).toEqual(["102.83", "103.24"]);
    expect(views.map((v) => v.coordinate())).toEqual([1000 - 102.83, 1000 - 103.24]);
    expect(views[0].backColor()).toBe(DEFAULTS.fib.colors.accent);
  });

  it("blinks when the price enters the zone from outside, not when a new grid starts with the price inside", () => {
    vi.useFakeTimers();
    let now = 0;
    const { primitive } = attach(() => now);
    primitive.setGrid(grid());
    primitive.setPrice(103); // first price after the build: inside, no blink
    expect(primitive.flashing()).toBe(false);
    primitive.setPrice(104);
    primitive.setPrice(103.1);
    expect(primitive.flashing()).toBe(true);
    now += DEFAULTS.fib.flashMs + 1;
    expect(primitive.flashing()).toBe(false);
    vi.advanceTimersByTime(DEFAULTS.fib.flashMs + 500);
  });

  it("does not blink while hidden", () => {
    const { primitive } = attach(() => 0);
    primitive.setGrid(grid());
    primitive.setShown(false);
    primitive.setPrice(101);
    primitive.setPrice(103);
    expect(primitive.flashing()).toBe(false);
  });

  it("draws the Swing Leg dashed from A to B", () => {
    const { primitive } = attach(() => 0);
    primitive.setGrid({ ...grid(), anchor: "leg", leg: { aTime: 1, aPrice: 100, bTime: 2, bPrice: 102 } });
    const calls: string[] = [];
    const ctx = new Proxy({}, {
      get: (_, key) => (key === "measureText" ? () => ({ width: 10 }) : (...args: unknown[]) => calls.push(`${String(key)}(${args.join(",")})`)),
      set: () => true,
    }) as unknown as CanvasRenderingContext2D;
    const renderer = primitive.paneViews()[0].renderer();
    renderer?.draw({ useMediaCoordinateSpace: (f: (s: unknown) => void) => f({ context: ctx, mediaSize: { width: 500, height: 300 } }) } as never);
    expect(calls).toContain(`setLineDash(${DEFAULTS.fib.legDash.join(",")})`);
    expect(calls).toContain(`moveTo(10,${1000 - 100})`);
    expect(calls).toContain(`lineTo(10,${1000 - 102})`);
  });

  it("redraws only when the grid really changes", () => {
    const { primitive, requestUpdate } = attach(() => 0);
    primitive.setGrid(grid());
    requestUpdate.mockClear();
    primitive.setGrid(grid());
    expect(requestUpdate).not.toHaveBeenCalled();
    primitive.setGrid(grid(100, 103));
    expect(requestUpdate).toHaveBeenCalled();
  });

  it("names the levels it draws, the zone and the chosen ones, and where the lines and the texts stand", () => {
    const { primitive } = attach(() => 0);
    expect(primitive.levels()).toEqual([]);
    primitive.setGrid(grid());
    primitive.setVisibleLevels([0.5]);
    // the anchor stands at x = 10
    expect(primitive.levels()).toEqual([
      { key: "fib|0.5", label: "Фибо 0.5", price: 101, fromX: 10 },
      { key: "fib|1.414", label: "Фибо 1.414", price: 102.83, fromX: 10 },
      { key: "fib|1.618", label: "Фибо 1.618", price: 103.24, fromX: 10 },
    ]);
    primitive.setLabelInset(100);
    const ctx = new Proxy({}, { get: (_, key) => () => (key === "measureText" ? { width: 90 } : undefined), set: () => true });
    const target = { useMediaCoordinateSpace: (f: (s: unknown) => void) => f({ context: ctx, mediaSize: { width: 500, height: 2000 } }) };
    primitive.paneViews()[0].renderer()?.draw(target as never);
    const y = 1000 - 103.24;
    expect(primitive.levels()[2].textBox).toEqual({ left: 304, right: 394, top: y - 14, bottom: y });
    primitive.setShown(false);
    expect(primitive.levels()).toEqual([]);
  });

  it("labels levels and marks a non-auto anchor", () => {
    expect(levelLabel(1.414, "102.83")).toBe("1.414 — 102.83");
    expect(anchorMarker("auto")).toBeNull();
    expect(anchorMarker("fallback")).toMatch(/пред/);
    expect(anchorMarker("manual")).toMatch(/вручную/);
    expect(anchorMarker("leg")).toBeNull();
    expect(anchorMarker("noLeg")).toMatch(/колено не найдено/);
  });
});
