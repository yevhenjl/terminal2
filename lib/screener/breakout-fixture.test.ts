import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parseKlineRows } from "@/lib/exchange/binance/klines";
import { parseRecording } from "@/lib/fixtures/recording";
import type { Candle } from "@/lib/types";
import { BreakoutTracker, breakoutContext, breakoutStrength, candleRvol, TF15_MS, type BreakoutEvent } from "./breakout";

// The committed recording's REST history of BTCUSDT 15m (1000 candles, ~10 days): every number of the
// Breakout (H_N, L_N, touches, ATR, Squeeze, EMA50, RVOL, Strength) against a brute-force reference written
// straight from PRD §10.3, at every candle that has the 200 closed candles of the warm-up before it.
const recording = parseRecording(readFileSync("fixtures/recording.jsonl", "utf8"));
const entry = recording.rest.find((e) => e.path === "/fapi/v1/klines" && e.params.interval === "15m")!;
const candles: Candle[] = parseKlineRows(entry.body, entry.at).filter((c) => c.closed);

/** ATR₁₄ by the definition: TR from the previous close, first value the mean of 14 TR, then Wilder's recursion. */
function refAtr(win: Candle[]): number {
  const tr = win.map((k, i) => (i === 0 ? k.h - k.l : Math.max(k.h - k.l, Math.abs(k.h - win[i - 1].c), Math.abs(k.l - win[i - 1].c))));
  let atr = tr.slice(0, 14).reduce((a, b) => a + b, 0) / 14;
  for (let i = 14; i < tr.length; i++) atr = (atr * 13 + tr[i]) / 14;
  return atr;
}

function refBbw(closes: number[], end: number): number {
  const xs = closes.slice(end - 19, end + 1);
  const mean = xs.reduce((a, b) => a + b, 0) / 20;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / 20);
  return (4 * sd) / mean;
}

function refSqueeze(win: Candle[]): number {
  const closes = win.map((k) => k.c);
  const last = closes.length - 1;
  const now = refBbw(closes, last);
  let below = 0;
  for (let j = last - 99; j < last; j++) if (refBbw(closes, j) < now) below++;
  return 1 - below / 99;
}

function refEma50(win: Candle[]): number {
  let e = win.slice(0, 50).reduce((a, k) => a + k.c, 0) / 50;
  for (let i = 50; i < win.length; i++) e = (2 / 51) * win[i].c + (49 / 51) * e;
  return e;
}

const c01 = (x: number) => Math.min(1, Math.max(0, x));

test("H_N, touches, ATR, Squeeze, EMA50, RVOL and Strength match the reference at every candle of the recording", () => {
  expect(candles.length).toBeGreaterThan(900);
  let checked = 0;
  for (let i = 200; i < candles.length; i++) {
    const win = candles.slice(i - 200, i);
    const ctx = breakoutContext(win)!;
    const last20 = win.slice(-20);
    const high = Math.max(...last20.map((k) => k.h));
    const low = Math.min(...last20.map((k) => k.l));
    const atr = refAtr(win);
    expect(ctx.high).toBe(high);
    expect(ctx.low).toBe(low);
    expect(ctx.atr).toBeCloseTo(atr, 8);
    expect(ctx.touchesUp).toBe(last20.filter((k) => high - k.h <= 0.25 * atr).length);
    expect(ctx.touchesDown).toBe(last20.filter((k) => k.l - low <= 0.25 * atr).length);
    const sq = refSqueeze(win);
    expect(ctx.squeeze).toBeCloseTo(sq, 10);
    expect(ctx.ema50).toBeCloseTo(refEma50(win), 6);
    expect(ctx.consolidation).toBe((high - low) / atr <= 6 || sq >= 0.75);

    // the next candle, closed: RVOL = its volume over the mean of the 20 before it
    const next = candles[i];
    const rvol = next.qv / (last20.reduce((a, k) => a + k.qv, 0) / 20);
    expect(candleRvol(next, ctx.volumes.slice(-20), next.t + TF15_MS)).toBeCloseTo(rvol, 10);
    const share = next.takerBuyQv / next.qv;
    const trend = next.c > refEma50(win);
    const strength = 30 * c01((rvol - 1) / 2) + 20 * sq + 15 * c01(ctx.touchesUp / 4) + 15 * c01(1.2 / 3) + 10 * c01((share - 0.5) / 0.15) + 10 * (trend ? 1 : 0);
    expect(breakoutStrength({ rvol, squeeze: sq, touches: ctx.touchesUp, oiChg3Pct: 1.2, takerShare: share, trend })).toBe(Math.round(strength));
    checked++;
  }
  expect(checked).toBeGreaterThan(700);
});

test("the state machine replayed over the recording (four prices per candle: open, extremes, close)", () => {
  const tracker = new BreakoutTracker();
  const log: string[] = [];
  const note = (events: BreakoutEvent[], t: number) => {
    for (const e of events) {
      log.push(`${new Date(t).toISOString().slice(5, 16)} ${e.row.side} ${e.type === "raised" ? "raised" : ""} ${e.row.state} L=${e.row.level} S=${e.row.strength}${e.row.overheated ? " перегрет" : ""}`.replace(/ +/g, " "));
    }
  };
  for (let i = 200; i < candles.length; i++) {
    const win = candles.slice(i - 200, i);
    const ctx = breakoutContext(win)!;
    const k = candles[i];
    const lastClosed = { candle: win.at(-1)!, rvol: candleRvol(win.at(-1)!, win.slice(-21, -1).map((c) => c.qv), k.t) };
    const path = k.c >= k.o ? [k.o, k.l, k.h, k.c] : [k.o, k.h, k.l, k.c];
    path.forEach((price, j) => {
      const now = k.t + ((j + 1) * TF15_MS) / 5;
      // the volume of the candle builds up along the path
      const forming: Candle = { ...k, c: price, qv: (k.qv * (j + 1)) / 4, takerBuyQv: (k.takerBuyQv * (j + 1)) / 4, closed: false };
      const rvol = candleRvol(forming, ctx.volumes.slice(-20), now);
      note(tracker.step("BTCUSDT", { ctx, forming, price, rvol, lastClosed, oiChg3Pct: null }, now), now);
    });
  }
  expect(log.length).toBeGreaterThan(0);
  expect(log).toMatchSnapshot();
});
