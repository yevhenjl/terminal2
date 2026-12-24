import { readFileSync } from "node:fs";
import { beforeEach, expect, test } from "vitest";
import type { BinanceBookEngine } from "@/lib/book/binance-engine";
import { BinanceBook } from "@/lib/book/binance-book";
import type { BybitBookEngine } from "@/lib/book/book-engine";
import { BybitBook } from "@/lib/book/bybit-book";
import { OrderBook, type BookFrame } from "@/lib/book/order-book";
import { parseBinanceDepthMessage, parseBinanceSnapshot } from "@/lib/exchange/binance/depth";
import { parseBybitDelta, parseBybitSnapshot } from "@/lib/exchange/bybit/orderbook";
import { parseRecording } from "@/lib/fixtures/recording";
import { BigTradeTape } from "@/lib/tape/tape";
import type { Hint } from "@/lib/types";
import { BookFeed, withoutTrades } from "./book-feed";
import { HintEngine } from "./engine";
import { CLIENT_RULES } from "./rules";
import { SpreadWatch } from "./spread-watch";

// Ticket 32 on the recorded BTCUSDT books (Bybit and Binance, recorded together): the whole way from the books through
// the strip's frames to the rules. The recording is calm (its real Walls are farther than 0.3%, |I| stays under 0.25), so
// each test plants its own order in the Bybit book; after the recorded minute the books stand still and time goes on.

const bybitRec = parseRecording(readFileSync("fixtures/bybit/book-BTCUSDT.jsonl", "utf8"));
const binanceRec = parseRecording(readFileSync("fixtures/binance/book-BTCUSDT.jsonl", "utf8"));
const STREAM = "btcusdt@depth@100ms";
const binanceWs = binanceRec.ws.filter((e) => e.stream === STREAM);
const start = bybitRec.startedAt;
const AT = { symbol: "BTCUSDT", tf: "5m" as const };
/** The bid Wall of the tests: ≈ 0.2% under the recorded mid (≈ 47 114–47 154), 14M USDT. */
const LEVEL = 47_050;
const QTY = 300;

class Replay {
  readonly bybit = new BybitBook();
  readonly binance = new BinanceBook();
  readonly tape = new BigTradeTape();
  readonly raised: Hint[] = [];
  /** Orders of the test: Bybit bid price → coins; laid over the recording at every step. */
  readonly planted = new Map<number, number>();
  /** Added to the Binance ask, chart units, for H19. */
  widen = 0;
  /** Of the view's height in prices. */
  zoom = 1;
  frame: BookFrame | null = null;
  /** Seconds since the start of the recording. */
  sec = 6;
  private readonly feed = new BookFeed();
  private readonly spread = new SpreadWatch();
  private readonly engine = new HintEngine(CLIENT_RULES);
  private readonly ob: OrderBook;
  private i = 0;
  private j = 0;
  private laid = false;

  constructor() {
    const snapshot = bybitRec.rest.find((e) => e.path === "/v5/market/full_orderbook")!;
    this.bybit.onSnapshot(parseBybitSnapshot((snapshot.body as { result: unknown }).result));
    // nothing here looks past ±3%, and thousands of far levels are most of a frame's work
    for (const side of [this.bybit.bids, this.bybit.asks] as Map<number, number>[]) {
      for (const price of side.keys()) if (Math.abs(price / LEVEL - 1) > 0.035) side.delete(price);
    }
    this.ob = new OrderBook(
      { status: () => "live", liveBook: () => ({ book: this.bybit, priceDiv: 1 }), open: () => {}, close: () => {} } as unknown as BybitBookEngine,
      { status: () => "live", book: (kind: string) => (kind === "depth" ? this.binance : null), setRpi: () => {}, open: () => {}, close: () => {} } as unknown as BinanceBookEngine,
      () => this.now(),
    );
    this.ob.open(AT.symbol, { source: "sum", rpi: false });
  }

  now(): number {
    return start + Math.round(this.sec * 1000);
  }

  /** Runs up to `sec`: a frame every 200 ms during the recording and every second after it, the rules once a second. */
  to(sec: number): this {
    while (this.sec < sec) {
      this.sec = Number((this.sec + (this.sec < 69 ? 0.2 : 1)).toFixed(1));
      this.books();
      const levels = this.bybit.bids as Map<number, number>;
      for (const [price, qty] of this.planted) {
        if (qty > 0) levels.set(price, qty);
        else levels.delete(price);
      }
      const now = this.now();
      this.frame = this.ob.frame({ from: LEVEL - 350 * this.zoom, to: LEVEL + 550 * this.zoom, heightPx: 800, tickSize: "0.1" });
      this.feed.update(this.frame, now);
      const { bid, ask } = this.binance.best();
      this.spread.tick(AT.symbol, bid!, ask! + this.widen);
      if (Number.isInteger(this.sec)) this.evaluate(now);
    }
    return this;
  }

  of(ruleId: string): Hint[] {
    return this.raised.filter((h) => h.ruleId === ruleId);
  }

  private evaluate(now: number): void {
    const reading = this.feed.read(AT.symbol, now);
    this.raised.push(...this.engine.step(AT, {
      nowMs: now, chart: null, nextFundingAt: null, dataAgeMs: 0, bookLostMs: null, walls: reading?.walls ?? [], imbalance: reading?.imbalance ?? null, spread: this.spread.read(AT.symbol, now, 0.1), chopThreshold: 61.8,
      repeatedWalls: reading?.repeated ?? [],
      pulledWalls: withoutTrades(reading?.vanished ?? [], (...args) => this.tape.filledBetween(...args)),
    }, now).raised);
  }

  private books(): void {
    const at = this.now();
    for (; this.i < bybitRec.ws.length && start + bybitRec.ws[this.i].t <= at; this.i++) {
      const { data, stream } = bybitRec.ws[this.i];
      this.bybit.onDelta(parseBybitDelta(data, stream)!);
      if (this.bybit.state() !== "live") this.bybit.tryPending();
    }
    const snapshot = binanceRec.rest.find((e) => e.path === "/fapi/v1/depth")!;
    for (; this.j < binanceWs.length && binanceRec.startedAt + binanceWs[this.j].t <= at; this.j++) {
      const e = binanceWs[this.j];
      if (!this.laid && e.t >= snapshot.t) {
        this.laid = true;
        this.binance.onSnapshot(parseBinanceSnapshot(snapshot.body));
      }
      this.binance.onEvent(parseBinanceDepthMessage({ stream: STREAM, data: e.data }, STREAM)!);
      if (this.binance.state() !== "live") this.binance.tryPending();
    }
  }
}

let r: Replay;
beforeEach(() => { r = new Replay(); });

test("the recorded minute as it was raises nothing", () => {
  expect(r.to(69).raised).toEqual([]);
});

test("H06: a Wall 0.2% away, once it has held its 30 s; again only after 5 minutes", () => {
  r.to(15).planted.set(LEVEL, QTY);
  r.to(44);
  expect(r.of("H06")).toEqual([]);
  r.to(50);
  expect(r.of("H06")).toMatchObject([{ severity: "info", payload: { wall: "bid" } }]);
  const [{ payload, text, ts }] = r.of("H06");
  expect(Math.abs(Number(payload.price) - LEVEL)).toBeLessThanOrEqual(r.frame!.step);
  expect(Number(payload.usdt)).toBeGreaterThanOrEqual(LEVEL * QTY);
  expect(payload.dist).toBeLessThanOrEqual(0.3);
  expect(text).toMatch(/^Цена у плотности на покупку: 1[4-7]\.\dM на 470\d\d/);
  const second = ts + 300_000;
  r.to((second - start) / 1000 - 1);
  expect(r.of("H06")).toHaveLength(1);
  r.to((second - start) / 1000 + 1);
  expect(r.of("H06").map((h) => h.ts)).toEqual([ts, second]);
});

test("H07: the Wall is pulled; a second one within 3 minutes stays silent, a later one does not", () => {
  const pullAt = (level: number, sec: number) => {
    r.to(sec - 40).planted.set(level, QTY);
    r.to(sec).planted.set(level, 0);
    r.to(sec + 4);
  };
  pullAt(LEVEL, 60);
  expect(r.of("H07")).toMatchObject([{ severity: "warning", payload: { wall: "bid" } }]);
  expect(r.of("H07")[0].text).toMatch(/^Плотность 1[4-7]\.\dM на 470\d\d(\.\d)? снята, возможен спуфинг$/);
  pullAt(LEVEL - 20, 120);
  expect(r.of("H07")).toHaveLength(1);
  pullAt(LEVEL - 40, 300);
  expect(r.of("H07")).toHaveLength(2);
});

test("H07: trades at the level mean it was filled, not pulled", () => {
  r.to(20).planted.set(LEVEL, QTY);
  r.to(60).planted.set(LEVEL, 0);
  // a seller hits the bids of the Wall's bin just before it is gone; a buyer's trade there says nothing about them
  r.tape.add({ firstId: 1, lastId: 1, time: r.now() + 100, price: LEVEL, qty: 0.5, sellerAggressor: true });
  r.to(66);
  expect(r.of("H07")).toEqual([]);
});

test("H29: the order is back where it was pulled three times, though it never held 30 s; another zoom keeps the count", () => {
  // stands 10 s, away 10 s
  for (const sec of [20, 40, 60]) {
    r.to(sec).planted.set(LEVEL, QTY);
    r.to(sec + 10).planted.set(LEVEL, 0);
  }
  r.to(80).planted.set(LEVEL, QTY);
  r.to(83);
  expect(r.raised).toEqual([]);
  r.zoom = 0.4;
  r.to(90);
  expect(r.of("H07")).toEqual([]);
  expect(r.of("H29")).toMatchObject([{ severity: "warning", payload: { wall: "bid", pulls: 3 } }]);
  expect(r.of("H29")[0].text).toMatch(/^Плотность 1[4-7]\.\dM на 470\d\d(\.\d+)?: снимали 3 раза за 10 мин, возможен спуфинг$/);
  // ten minutes later the pulls are old: the Wall is like any other
  const wall = () => r.frame!.walls.find((w) => w.side === "bid" && w.from <= LEVEL && w.to > LEVEL)!;
  expect(wall().pulls).toBe(3);
  r.to(690);
  expect(wall().pulls).toBe(0);
});

test("H13: 0.4 of the ±0.5% band for more than 10 s; again only after 2 minutes", () => {
  r.to(20).planted.set(LEVEL, 10 * QTY);
  r.to(30);
  expect(r.frame!.imbalance[0].value).toBeGreaterThan(0.4);
  expect(r.of("H13")).toEqual([]);
  r.to(32);
  expect(r.of("H13")).toMatchObject([{ severity: "info", payload: { side: "long" } }]);
  expect(r.of("H13")[0].text).toMatch(/^Перевес покупателей в стакане \d\d%$/);
  const ts = r.of("H13")[0].ts;
  r.to((ts - start) / 1000 + 119);
  expect(r.of("H13")).toHaveLength(1);
  r.to((ts - start) / 1000 + 121);
  expect(r.of("H13").map((h) => h.ts)).toEqual([ts, ts + 120_000]);
});

test("H19: the spread of the recorded quotes, widened; again only after 5 minutes", () => {
  r.to(320).widen = 5;
  r.to(324);
  expect(r.of("H19")).toEqual([]); // wide, but not for 5 seconds yet
  r.to(327);
  expect(r.of("H19")).toMatchObject([{ severity: "warning" }]);
  const [{ payload, text, ts }] = r.of("H19");
  expect(Number(payload.bps)).toBeGreaterThan(3 * Number(payload.median));
  expect(text).toMatch(/^Спред расширен до 1\.\d+ б\.п\., вход дороже$/);
  r.to((ts - start) / 1000 + 299);
  expect(r.of("H19")).toHaveLength(1);
  r.to((ts - start) / 1000 + 301);
  expect(r.of("H19")).toHaveLength(2);
});
