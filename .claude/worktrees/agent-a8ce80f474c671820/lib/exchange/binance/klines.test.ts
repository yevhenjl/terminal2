import { describe, expect, test } from "vitest";
import rest from "@/fixtures/binance/klines-BTCUSDT-5m.json";
import stream from "@/fixtures/binance/kline-stream-BTCUSDT-5m.json";
import { mergeHistoryWithBuffer, upsertCandle } from "@/lib/chart/merge-candles";
import { classifyKlineMessage, klineStreamName, parseKlineEvent } from "./kline-stream";
import { parseKlineRows } from "./klines";

const FIVE_MIN = 300_000;
const history = parseKlineRows(rest.rows, rest.fetchedAt);
const events = stream.events.map((e) => {
  const update = parseKlineEvent(e);
  if (!update) throw new Error("fixture event did not parse");
  return update;
});

describe("REST klines fixture", () => {
  test("30 ascending 5m candles; only the forming last one is unclosed", () => {
    expect(history).toHaveLength(30);
    history.forEach((c, i) => {
      if (i > 0) expect(c.t - history[i - 1].t).toBe(FIVE_MIN);
      expect(c.closed).toBe(i < 29);
      expect(c.h).toBeGreaterThanOrEqual(Math.max(c.o, c.c));
      expect(c.l).toBeLessThanOrEqual(Math.min(c.o, c.c));
    });
  });

  test("maps the positional row to canonical Candle fields", () => {
    const row = rest.rows[0];
    expect(history[0]).toEqual({
      t: row[0], o: Number(row[1]), h: Number(row[2]), l: Number(row[3]), c: Number(row[4]),
      v: Number(row[5]), qv: Number(row[7]), trades: row[8], takerBuyQv: Number(row[10]), closed: true,
    });
  });

  test("rejects malformed rows", () => {
    expect(() => parseKlineRows([[1, "x"]], 0)).toThrow();
    expect(() => parseKlineRows({}, 0)).toThrow();
  });
});

describe("kline stream fixture", () => {
  test("parses the event into a Candle in UTC milliseconds", () => {
    const raw = stream.events[0];
    expect(events[0]).toMatchObject({ symbol: "BTCUSDT", tf: "5m", eventTime: raw.E });
    expect(events[0].candle).toMatchObject({
      t: raw.k.t, c: Number(raw.k.c), qv: Number(raw.k.q), takerBuyQv: Number(raw.k.Q), closed: false,
    });
  });

  test("combined-stream envelopes are unwrapped, other messages are ignored", () => {
    expect(parseKlineEvent({ stream: "btcusdt@kline_5m", data: stream.events[0] })?.symbol).toBe("BTCUSDT");
    expect(parseKlineEvent({ result: null, id: 1 })).toBeNull();
    expect(parseKlineEvent("pong")).toBeNull();
    expect(parseKlineEvent(null)).toBeNull();
  });

  test("names the stream to subscribe to", () => {
    expect(klineStreamName("BTCUSDT", "5m")).toBe("btcusdt@kline_5m");
  });

  test("classifies messages: kline, other (acks, pongs) and invalid kline events", () => {
    expect(classifyKlineMessage(stream.events[0]).kind).toBe("kline");
    expect(classifyKlineMessage({ result: null, id: 1 }).kind).toBe("other");
    expect(classifyKlineMessage("pong").kind).toBe("other");
    expect(classifyKlineMessage(null).kind).toBe("other");
    // a kline event whose payload does not validate must be reported, not silently dropped
    expect(classifyKlineMessage({ ...stream.events[0], k: { ...stream.events[0].k, c: "abc" } }).kind).toBe("invalid");
    expect(classifyKlineMessage({ e: "kline", E: 1 }).kind).toBe("invalid");
    expect(classifyKlineMessage({ stream: "x", data: { e: "kline" } }).kind).toBe("invalid");
  });
});

describe("history load racing a candle close (fixture)", () => {
  // REST answered while candle 1797492300000 was forming; the stream (opened first and buffered)
  // saw it close and the next candle open.
  const buffered = events.map((e) => e.candle);
  const formingT = history[29].t;

  test("the closing candle keeps its final values and the new candle is present", () => {
    const merged = mergeHistoryWithBuffer(history, buffered);
    const closing = events.find((e) => e.candle.closed)!.candle;
    expect(closing.t).toBe(formingT);
    expect(merged).toHaveLength(31);
    expect(merged[29]).toEqual(closing);
    expect(merged[29].closed).toBe(true);
    expect(merged[29].c).not.toBe(history[29].c);
    expect(merged[30].t).toBe(formingT + FIVE_MIN);
    expect(merged[30].closed).toBe(false);
  });

  test("without the merge the closed candle would stay stale", () => {
    expect(history[29].closed).toBe(false);
  });

  test("live updates after the merge keep the series ascending and unique", () => {
    let series = mergeHistoryWithBuffer(history, buffered);
    series = upsertCandle(series, { ...series[30], c: series[30].c + 1 });
    expect(series).toHaveLength(31);
    expect(new Set(series.map((c) => c.t)).size).toBe(31);
  });
});
