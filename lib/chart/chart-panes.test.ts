import { expect, test } from "vitest";
import type { IChartApi } from "lightweight-charts";
import type { Candle } from "@/lib/types";
import { ChartPanes } from "./chart-panes";

type Call = { op: "setData" | "update"; data: unknown };

/** Stands in for lightweight-charts, which needs a canvas: records what each series is told, like the real one it throws on an update older than its newest point. */
function fakeChart() {
  const series: { calls: Call[]; newest: number }[] = [];
  const chart = {
    addSeries: () => {
      const s = { calls: [] as Call[], newest: -Infinity };
      series.push(s);
      return {
        setData: (data: { time: number }[]) => { s.calls.push({ op: "setData", data }); s.newest = data.at(-1)?.time ?? -Infinity; },
        update: (point: { time: number }) => {
          if (point.time < s.newest) throw new Error("Cannot update oldest data");
          s.calls.push({ op: "update", data: point }); s.newest = point.time;
        },
        applyOptions: () => {},
      };
    },
    panes: () => [{ setStretchFactor: () => {} }, { setStretchFactor: () => {} }, { setStretchFactor: () => {} }],
  } as unknown as IChartApi;
  // addSeries order in ChartPanes: projection, bars, sma, oi, delta, cvd
  return { chart, series, projection: () => series[0], bars: () => series[1] };
}

const candle = (t: number, over: Partial<Candle> = {}): Candle => ({
  t, o: 100, h: 110, l: 90, c: 105, v: 10, qv: 1000, takerBuyQv: 500, trades: 1, closed: true, ...over,
});

test("a full redraw on another timeframe replaces the projection tail instead of updating backwards", () => {
  const { chart, projection } = fakeChart();
  const panes = new ChartPanes(chart);
  const T5 = 300_000;
  const T15 = 900_000;
  // 5m chart, 4 minutes into the forming candle at 12:20 → tail at 12:20
  const five = [candle(12 * 3_600_000 + 15 * 60_000), candle(12 * 3_600_000 + 20 * 60_000, { closed: false })];
  panes.setVolume(five, { unit: "usdt", tfMs: T5, nowMs: five[1].t + 240_000, full: true });
  expect(projection().newest).toBe(five[1].t / 1000);
  // switched to 15m: forming candle opened 12:15, so its tail is older than the 5m one
  const fifteen = [candle(12 * 3_600_000), candle(12 * 3_600_000 + 15 * 60_000, { closed: false })];
  expect(() => panes.setVolume(fifteen, { unit: "usdt", tfMs: T15, nowMs: fifteen[1].t + 600_000, full: true })).not.toThrow();
  expect(projection().newest).toBe(fifteen[1].t / 1000);
});

test("a full redraw without a projection leaves no tail behind", () => {
  const { chart, projection } = fakeChart();
  const panes = new ChartPanes(chart);
  const forming = [candle(0), candle(300_000, { closed: false })];
  panes.setVolume(forming, { unit: "usdt", tfMs: 300_000, nowMs: 300_000 + 200_000, full: true });
  panes.setVolume(forming, { unit: "usdt", tfMs: 300_000, nowMs: 300_000 + 10_000, full: true });
  expect(projection().calls.at(-1)).toEqual({ op: "setData", data: [] });
});

test("a new candle opening redraws the series, so the old forming bar loses a highlight it no longer deserves", () => {
  const { chart, bars } = fakeChart();
  const panes = new ChartPanes(chart);
  const first = [candle(0), candle(300_000, { closed: false })];
  panes.setVolume(first, { unit: "usdt", tfMs: 300_000, nowMs: 300_000 + 100_000, full: true });
  const second = [candle(0), candle(300_000), candle(600_000, { closed: false })];
  panes.setVolume(second, { unit: "usdt", tfMs: 300_000, nowMs: 600_000 + 1000, full: false });
  expect(bars().calls.at(-1)).toMatchObject({ op: "setData" });
});

test("the legend readout is the newest bar of what was drawn", () => {
  const { chart } = fakeChart();
  const panes = new ChartPanes(chart);
  expect(panes.volumeReadout()).toBeNull();
  panes.setVolume([candle(0, { qv: 7, v: 3 })], { unit: "coins", tfMs: 300_000, nowMs: 400_000, full: true });
  expect(panes.volumeReadout()).toEqual({ mode: "volume", value: 3, sma: null });
});

test("delta and CVD modes: each draws its own series and clears the others", () => {
  const { chart, series } = fakeChart();
  const panes = new ChartPanes(chart);
  const [projection, bars, sma, , delta, cvd] = [0, 1, 2, 3, 4, 5].map((i) => () => series[i]);
  // Δ = 2·takerBuyQv − qv: +200, −400
  const candles = [candle(0, { takerBuyQv: 600 }), candle(300_000, { takerBuyQv: 300, closed: false })];
  const opts = { unit: "usdt" as const, tfMs: 300_000, nowMs: 400_000, full: true };
  panes.setVolume(candles, opts);
  expect(bars().newest).toBe(300);

  panes.setVolume(candles, { ...opts, full: false, mode: "delta" });
  expect(delta().calls.at(-1)).toMatchObject({ op: "setData", data: [{ time: 0, value: 200 }, { time: 300, value: -400 }] });
  for (const s of [bars(), sma(), projection()]) expect(s.calls.at(-1)).toEqual({ op: "setData", data: [] });
  expect(panes.volumeReadout()).toEqual({ mode: "delta", value: -400, sma: null });

  panes.setVolume(candles, { ...opts, full: false, mode: "cvd", cvdAnchor: { from: 0 } });
  expect(delta().calls.at(-1)).toEqual({ op: "setData", data: [] });
  expect(cvd().calls.at(-1)).toMatchObject({ op: "setData", data: [{ time: 0, value: 200 }, { time: 300, value: -200 }] });
  expect(panes.volumeReadout()).toEqual({ mode: "cvd", value: -200, sma: null });

  // a live update of the forming candle only moves the newest point
  panes.setVolume([candles[0], { ...candles[1], takerBuyQv: 500 }], { ...opts, full: false, mode: "cvd", cvdAnchor: { from: 0 } });
  expect(cvd().calls.at(-1)).toEqual({ op: "update", data: { time: 300, value: 200 } });
});
