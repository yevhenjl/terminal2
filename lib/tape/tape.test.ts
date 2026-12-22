import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import type { AggTrade } from "@/lib/chart/agg-delta";
import { parseMarketEvent } from "@/lib/exchange/binance/market-stream";
import { parseRecording } from "@/lib/fixtures/recording";
import { hourTurnoverPerMin } from "@/lib/book/walls";
import type { Candle } from "@/lib/types";
import { BigTradeTape, turnoverThreshold } from "./tape";

let nextId = 1;
const trade = (time: number, price: number, qty: number, sell: boolean): AggTrade => {
  const firstId = nextId;
  nextId += 2;
  return { firstId, lastId: firstId + 1, time, price, qty, sellerAggressor: sell };
};

describe("tape threshold (PRD §8)", () => {
  test("max(10 000 USDT; 0.1 × the hour's average 1m turnover)", () => {
    expect(turnoverThreshold(DEFAULTS.tape, null)).toBe(10_000);
    expect(turnoverThreshold(DEFAULTS.tape, 50_000)).toBe(10_000);
    expect(turnoverThreshold(DEFAULTS.tape, 2_000_000)).toBe(200_000);
  });

  test("the hour's 1m turnover comes from the closed candles of the chart's timeframe", () => {
    const c = (t: number, qv: number, closed = true): Candle => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1, qv, takerBuyQv: 0, trades: 1, closed });
    const fiveMin = Array.from({ length: 12 }, (_, i) => c(i * 300_000, 5_000_000));
    // 12 closed 5m candles of 5M each: 60M over 60 minutes; the forming candle does not count
    expect(hourTurnoverPerMin([...fiveMin, c(3_600_000, 99e9, false)], 300_000)).toBe(1_000_000);
    expect(hourTurnoverPerMin(fiveMin.slice(1), 300_000)).toBeNull();
    expect(hourTurnoverPerMin([c(0, 120_000_000)], 3_600_000)).toBe(2_000_000);
  });
});

describe("big-trade tape (PRD §8)", () => {
  test("same-side trades within 100 ms of the first are one print at their volume-weighted price", () => {
    const tape = new BigTradeTape();
    expect(tape.add(trade(1_000, 100, 40, false))).toBe(false); // 4 000: below the threshold
    expect(tape.add(trade(1_050, 101, 40, false))).toBe(false); // 8 040
    expect(tape.add(trade(1_100, 102, 40, false))).toBe(true); // 12 120 at 100 ms: in
    expect(tape.rows()).toHaveLength(1);
    const [print] = tape.rows();
    expect(print.side).toBe("buy");
    expect(print.time).toBe(1_000);
    expect(print.usdt).toBeCloseTo(12_120);
    expect(print.price).toBeCloseTo(101);
    // 101 ms after the first trade: a new run
    tape.add(trade(1_101, 102, 1, false));
    expect(tape.rows()[0].usdt).toBeCloseTo(12_120);
  });

  test("a print that grows after entering the tape is updated in place, not added twice", () => {
    const tape = new BigTradeTape();
    tape.add(trade(0, 100, 150, true)); // 15 000 sell
    tape.add(trade(30, 100, 50, true)); // 20 000
    expect(tape.rows()).toHaveLength(1);
    expect(tape.rows()[0]).toMatchObject({ side: "sell", usdt: 20_000 });
  });

  test("the other side starts a new run, and small trades never show", () => {
    const tape = new BigTradeTape();
    tape.add(trade(0, 100, 60, false));
    tape.add(trade(10, 100, 60, true)); // a sell breaks the buy run: neither reaches 10 000
    tape.add(trade(20, 100, 60, false));
    expect(tape.rows()).toEqual([]);
  });

  test("the threshold follows the turnover; the tape keeps the last 200 rows, newest first", () => {
    const tape = new BigTradeTape();
    tape.setTurnover(1_000_000); // threshold 100 000
    tape.add(trade(0, 100, 900, false)); // 90 000: below
    expect(tape.rows()).toEqual([]);
    for (let i = 0; i < 250; i++) tape.add(trade(1_000 + i * 1_000, 100, 1_000 + i, i % 2 === 0));
    expect(tape.rows()).toHaveLength(DEFAULTS.tape.keep);
    expect(tape.rows()[0].time).toBe(250_000);
    expect(tape.rows().at(-1)!.time).toBe(51_000);
  });

  test("prints of 5 thresholds and more are the chart's circles", () => {
    const tape = new BigTradeTape();
    tape.add(trade(0, 100, 400, false)); // 40 000: tape only
    tape.add(trade(1_000, 100, 300, true)); // 30 000
    tape.add(trade(1_050, 100, 200, true)); // 50 000 merged: a circle
    expect(tape.rows()).toHaveLength(2);
    expect(tape.bubbles()).toHaveLength(1);
    expect(tape.bubbles()[0]).toMatchObject({ side: "sell", usdt: 50_000, time: 1_000 });
    tape.add(trade(1_080, 100, 100, true)); // grows in place
    expect(tape.bubbles()).toHaveLength(1);
    expect(tape.bubbles()[0].usdt).toBe(60_000);
  });

  test("filledBetween: the same sum over the trades of a moment, both ends included", () => {
    const tape = new BigTradeTape();
    for (const [time, price, sellerAggressor] of [[1000, 99.5, true], [2000, 99, true], [2000, 99.5, false], [3000, 100, true], [3001, 99.5, true]] as const) {
      tape.add({ firstId: time, lastId: time, time, price, qty: 1, sellerAggressor });
    }
    expect(tape.filledBetween("bid", 99, 100, 1001, 3000)).toBe(99);
    expect(tape.filledBetween("bid", 99, 100, 1000, 3001)).toBe(298);
    expect(tape.filledBetween("ask", 99, 100, 0, 9000)).toBe(99.5);
    expect(tape.filledBetween("bid", 99, 100, 3002, 9000)).toBe(0);
  });

  test("filled at a Wall: aggressor sells in a bid bin, buys in an ask bin, over the last minute", () => {
    const tape = new BigTradeTape();
    tape.add(trade(0, 99.5, 10, true)); // 995 sold into bids at 99.5
    tape.add(trade(30_000, 99.9, 20, true)); // 1 998
    tape.add(trade(30_001, 99.7, 5, false)); // a buy at the bid bin: does not eat the bid Wall
    tape.add(trade(40_000, 101.2, 10, false)); // 1 012 bought from asks
    tape.add(trade(40_001, 100, 10, true)); // outside [99, 100)
    expect(tape.filled("bid", 99, 100)).toBeCloseTo(995 + 1_998);
    expect(tape.filled("ask", 101, 102)).toBeCloseTo(1_012);
    // a minute after the first trade it leaves the window
    tape.add(trade(60_001, 150, 1, false));
    expect(tape.filled("bid", 99, 100)).toBeCloseTo(1_998);
  });
});

describe("review fixes", () => {
  test("once the turnover is known, prints let in under the floor that are below the new threshold go", () => {
    const tape = new BigTradeTape();
    tape.add(trade(0, 100, 200, false)); // 20 000
    tape.add(trade(1_000, 100, 600, true)); // 60 000: a circle under the floor
    tape.add(trade(2_000, 100, 3_000, false)); // 300 000
    expect(tape.rows()).toHaveLength(3);
    expect(tape.bubbles()).toHaveLength(2);
    tape.setTurnover(500_000); // threshold 50 000, circles from 250 000
    expect(tape.rows().map((p) => p.usdt)).toEqual([300_000, 60_000]);
    expect(tape.bubbles().map((p) => p.usdt)).toEqual([300_000]);
  });

  test("the fill buffer holds one minute even when nothing reads it", () => {
    const tape = new BigTradeTape();
    for (let i = 0; i < 200_000; i++) tape.add(trade(i * 10, 100, 0.01, i % 2 === 0));
    const held = (tape as unknown as { fills: unknown[]; fillHead: number });
    expect(held.fills.length - held.fillHead).toBeLessThanOrEqual(6_001);
    expect(held.fills.length).toBeLessThanOrEqual(12_002);
  });

  test("a quiet minute empties the fills by the clock", () => {
    const tape = new BigTradeTape();
    tape.add(trade(1_000, 99.5, 10, true));
    expect(tape.filled("bid", 99, 100, 30_000)).toBeCloseTo(995);
    expect(tape.filled("bid", 99, 100, 61_001)).toBe(0);
  });
});

// Acceptance of ticket 26: on the fixture the tape shows every print above the threshold
describe("big-trade tape on the committed recording", () => {
  const recording = parseRecording(readFileSync("fixtures/recording.jsonl", "utf8"));
  const trades: AggTrade[] = [];
  for (const e of recording.ws) {
    if (e.stream !== "btcusdt@aggTrade") continue;
    const ev = parseMarketEvent(e.data);
    if (ev?.kind === "aggTrade" && ev.trade) trades.push({ ...ev.trade, time: ev.time, price: ev.price });
  }

  test("every merged print at or above the threshold is in the tape, nothing below it", () => {
    expect(trades.length).toBeGreaterThan(1_000);
    // the app's own threshold on this recording (≈1.7M from the recorded 5m turnover, checked in e2e/fixtures.spec.ts)
    // is above every recorded print; a lower one makes the rule visible: some prints above it, most below
    const qvPerMin = 1_500_000;
    const threshold = turnoverThreshold(DEFAULTS.tape, qvPerMin);
    const tape = new BigTradeTape({ ...DEFAULTS.tape, keep: 100_000 });
    tape.setTurnover(qvPerMin);
    for (const t of trades) tape.add(t);

    // the rule recomputed independently: runs of one side, each trade within mergeMs of the run's first
    const expected: { time: number; usdt: number; side: string }[] = [];
    let run: { time: number; usdt: number; side: string } | null = null;
    const close = () => { if (run && run.usdt >= threshold) expected.push(run); };
    for (const t of trades) {
      const side = t.sellerAggressor ? "sell" : "buy";
      if (run && run.side === side && t.time >= run.time && t.time - run.time <= DEFAULTS.tape.mergeMs) run.usdt += t.price * t.qty;
      else { close(); run = { time: t.time, usdt: t.price * t.qty, side }; }
    }
    close();

    expect(expected.length).toBeGreaterThan(5);
    const got = [...tape.rows()].reverse().map((p) => ({ time: p.time, usdt: p.usdt, side: p.side }));
    expect(got).toHaveLength(expected.length);
    got.forEach((p, i) => {
      expect(p.time).toBe(expected[i].time);
      expect(p.side).toBe(expected[i].side);
      expect(p.usdt).toBeCloseTo(expected[i].usdt, 4);
    });
  });
});
