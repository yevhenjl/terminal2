import { describe, expect, test } from "vitest";
import type { Candle } from "@/lib/types";
import { mergeHistoryWithBuffer, mergeRepair, upsertCandle } from "./merge-candles";

const STEP = 300_000;
const candle = (i: number, over: Partial<Candle> = {}): Candle => ({
  t: 1_000_000 + i * STEP, o: 10, h: 12, l: 9, c: 11, v: 1, qv: 11, takerBuyQv: 5, trades: 3,
  closed: true, ...over,
});

describe("mergeHistoryWithBuffer", () => {
  test("returns history unchanged when nothing was buffered", () => {
    const history = [candle(0), candle(1)];
    expect(mergeHistoryWithBuffer(history, [])).toEqual(history);
  });

  test("WebSocket data overwrites REST for the same openTime", () => {
    const history = [candle(0), candle(1, { c: 11, closed: false })];
    const live = candle(1, { c: 15, h: 15, closed: false });
    expect(mergeHistoryWithBuffer(history, [live])).toEqual([candle(0), live]);
  });

  test("a candle that closed during the history load is not lost", () => {
    // REST answered while candle 1 was still forming; the stream delivered its close and candle 2
    const history = [candle(0), candle(1, { c: 11, closed: false })];
    const closing = candle(1, { c: 13, h: 13, closed: true });
    const next = candle(2, { o: 13, c: 13, closed: false });
    const merged = mergeHistoryWithBuffer(history, [closing, next]);
    expect(merged).toEqual([candle(0), closing, next]);
  });

  test("the latest buffered event of a candle wins", () => {
    const merged = mergeHistoryWithBuffer(
      [candle(0)],
      [candle(1, { c: 11, closed: false }), candle(1, { c: 14, closed: false })],
    );
    expect(merged.map((c) => c.c)).toEqual([11, 14]);
  });

  test("a closed REST candle is not replaced by an older unclosed event", () => {
    const history = [candle(0, { c: 20, closed: true })];
    expect(mergeHistoryWithBuffer(history, [candle(0, { c: 11, closed: false })])).toEqual(history);
  });

  test("buffered events older than the history are dropped, output stays ascending", () => {
    const merged = mergeHistoryWithBuffer([candle(5), candle(6)], [candle(1), candle(7)]);
    expect(merged.map((c) => c.t)).toEqual([candle(5).t, candle(6).t, candle(7).t]);
  });

  test("works with empty history", () => {
    expect(mergeHistoryWithBuffer([], [candle(2), candle(1)]).map((c) => c.t)).toEqual([
      candle(1).t, candle(2).t,
    ]);
  });
});

describe("upsertCandle", () => {
  test("replaces the forming last candle", () => {
    const series = [candle(0), candle(1, { closed: false })];
    const next = candle(1, { c: 99, closed: false });
    expect(upsertCandle(series, next)).toEqual([candle(0), next]);
  });

  test("appends a candle that opens after the last one", () => {
    const series = [candle(0)];
    expect(upsertCandle(series, candle(1))).toEqual([candle(0), candle(1)]);
  });

  test("fixes a mid-series candle by openTime and ignores unknown older ones", () => {
    const series = [candle(0), candle(1), candle(2)];
    const fixed = candle(1, { c: 77 });
    expect(upsertCandle(series, fixed)[1]).toEqual(fixed);
    expect(upsertCandle(series, candle(-5))).toEqual(series);
  });

  test("does not mutate its input", () => {
    const series = [candle(0)];
    upsertCandle(series, candle(1));
    expect(series).toHaveLength(1);
  });
});

describe("mergeRepair (reconnect gap, PRD §5 step 6)", () => {
  test("fills the candles missed while the connection was down", () => {
    const series = [candle(0), candle(1), candle(2, { closed: false })];
    // candles 2..4 happened during the outage; REST knows them, the live event for candle 5 came after
    const recent = [candle(1), candle(2), candle(3), candle(4, { closed: false })];
    const merged = mergeRepair(series, recent, []);
    expect(merged.map((c) => c.t)).toEqual([0, 1, 2, 3, 4].map((i) => candle(i).t));
    expect(merged[2].closed).toBe(true);
  });

  test("events that arrived during the repair request win over REST", () => {
    const series = [candle(0), candle(1, { closed: false })];
    const recent = [candle(0), candle(1, { closed: false, c: 11 })];
    const live = candle(1, { closed: false, c: 14 });
    expect(mergeRepair(series, recent, [live])[1].c).toBe(14);
  });

  test("keeps older candles that the 50-candle window no longer covers", () => {
    const series = [candle(0), candle(1), candle(2)];
    const merged = mergeRepair(series, [candle(2), candle(3)], []);
    expect(merged.map((c) => c.t)).toEqual([0, 1, 2, 3].map((i) => candle(i).t));
  });

  test("a closed candle is never replaced by an unclosed one", () => {
    const series = [candle(0, { closed: true, c: 12 })];
    expect(mergeRepair(series, [candle(0, { closed: false, c: 99 })], [])[0].c).toBe(12);
  });
});
