import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parseMiniTickerFrame } from "@/lib/exchange/binance/tickers";
import { parseRecording } from "@/lib/fixtures/recording";
import { ImpulseWindow } from "./impulse";
import { PriceRing } from "./price-ring";

// The committed 30 min recording of `!miniTicker@arr` (12 liquid symbols), sampled once a second the
// way the engine does: the last price received before each tick, carried over when nothing came.
const recording = parseRecording(readFileSync("fixtures/recording.jsonl", "utf8"));
const frames = recording.ws.filter((e) => e.stream === "!miniTicker@arr");
const lastSec = Math.floor(frames.at(-1)!.t / 1000);

function sampled(): Map<string, number[]> {
  const series = new Map<string, number[]>();
  const last = new Map<string, number>();
  let i = 0;
  for (let sec = 0; sec <= lastSec; sec++) {
    while (i < frames.length && frames[i].t < (sec + 1) * 1000) {
      for (const t of parseMiniTickerFrame(frames[i].data) ?? []) last.set(t.symbol, t.last);
      i++;
    }
    for (const [symbol, price] of last) {
      let s = series.get(symbol);
      if (!s) series.set(symbol, (s = new Array<number>(sec).fill(NaN)));
      s.push(price);
    }
  }
  return series;
}

/** Brute force: M↑₅, M↓₅ and R₅ at every second, straight from the definitions of PRD §10.2. */
function reference(prices: number[], sec: number) {
  const window = prices.slice(Math.max(0, sec - 300), sec + 1).filter((p) => !Number.isNaN(p));
  const now = prices[sec];
  const r5 = sec >= 300 && !Number.isNaN(prices[sec - 300]) ? (now / prices[sec - 300] - 1) * 100 : null;
  return { up: (now / Math.min(...window) - 1) * 100, down: (now / Math.max(...window) - 1) * 100, r5 };
}

test("M↑₅, M↓₅ and R₅ match the brute-force reference at every second of the recording", () => {
  const series = sampled();
  expect(series.size).toBe(12);
  const peaks: Record<string, { up: number; down: number }> = {};
  for (const [symbol, prices] of series) {
    const window = new ImpulseWindow();
    const ring = new PriceRing(360);
    let peakUp = 0;
    let peakDown = 0;
    for (let sec = 0; sec < prices.length; sec++) {
      if (Number.isNaN(prices[sec])) continue;
      window.push(sec, prices[sec]);
      ring.push(sec, prices[sec]);
      const m = window.metrics(prices[sec])!;
      const ref = reference(prices, sec);
      expect(m.upPct).toBeCloseTo(ref.up, 10);
      expect(m.downPct).toBeCloseTo(ref.down, 10);
      const r5 = ring.changePct(sec, 300);
      if (ref.r5 === null) expect(r5).toBeNull();
      else expect(r5).toBeCloseTo(ref.r5, 10);
      peakUp = Math.max(peakUp, m.upPct);
      peakDown = Math.min(peakDown, m.downPct);
    }
    peaks[symbol] = { up: Math.round(peakUp * 1000) / 1000, down: Math.round(peakDown * 1000) / 1000 };
  }
  // Pinned reference values of this recording: a calm half hour, no symbol came near the 5% Impulse
  expect(peaks).toMatchSnapshot();
  for (const { up, down } of Object.values(peaks)) expect(Math.max(up, -down)).toBeLessThan(5);
});
