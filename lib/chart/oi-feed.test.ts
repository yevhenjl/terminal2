import { afterEach, beforeEach, expect, test, vi } from "vitest";
import limit from "@/fixtures/binance/oi-limit-BTCUSDT.json";
import type { OIPoint } from "@/lib/types";
import { OiFeed, type OiFeedOptions, type OiLive } from "./oi-feed";

const T = 300_000; // 5m
const DAY = 86_400_000;
const silent = { info: () => {}, warn: () => {} };
// A candle boundary well inside the 30-day window of the fake clock
const NOW0 = Date.UTC(2026, 11, 17, 8, 32, 30); // 08:32:30, forming candle opened 08:30
const OPEN = Date.UTC(2026, 11, 17, 8, 30);

const pt = (t: number, oiUsdt: number): OIPoint => ({ t, oi: oiUsdt / 100, oiUsdt });
const flush = () => vi.advanceTimersByTimeAsync(0);

type Over = Partial<Omit<OiFeedOptions, "fetchHistory">> & {
  /** Binance-only pages, as plain point lists. */
  fetchHistory?: (endTime?: number) => Promise<OIPoint[]>;
  /** Whole pages (the sum, with its `bybit` state). */
  fetchPage?: OiFeedOptions["fetchHistory"];
};

function makeFeed({ fetchHistory, fetchPage, ...over }: Over = {}) {
  const history = fetchHistory ?? vi.fn(async (): Promise<OIPoint[]> => [pt(OPEN - 2 * T, 1000), pt(OPEN - T, 1100)]);
  const live = vi.fn(async (): Promise<OiLive> => ({ oi: 12 }));
  const feed = new OiFeed({
    symbol: "BTCUSDT", candleMs: T, stepMs: T,
    fetchHistory: fetchPage ?? (async (endTime) => ({ points: await history(endTime) })),
    fetchLive: live, getPrice: () => 100, now: () => Date.now(), log: silent, ...over,
  });
  return { feed, history, live };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW0);
});
afterEach(() => vi.useRealTimers());

test("loads the history page, then adds the live point on the forming candle (OI coins × price)", async () => {
  const { feed } = makeFeed();
  feed.start();
  await flush();
  expect(feed.snapshot().points).toEqual([pt(OPEN - 2 * T, 1000), pt(OPEN - T, 1100), { t: OPEN, oi: 12, oiUsdt: 1200 }]);
  expect(feed.snapshot().loaded).toBe(true);
});

test("the last point is refreshed every 10 s (PRD §8 acceptance)", async () => {
  let oi = 12;
  const { feed } = makeFeed({ fetchLive: vi.fn(async () => ({ oi: oi++, time: Date.now() })) });
  feed.start();
  await flush();
  const last = () => feed.snapshot().points.at(-1)!.oi;
  expect(last()).toBe(12);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(last()).toBe(13);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(last()).toBe(14);
});

test("a new candle gets its own live point; the previous one keeps its last value", async () => {
  let oi = 12;
  const { feed } = makeFeed({ fetchLive: vi.fn(async () => ({ oi: oi++, time: Date.now() })) });
  feed.start();
  await flush();
  await vi.advanceTimersByTimeAsync(180_000); // 08:35:30, next candle
  const points = feed.snapshot().points;
  expect(points.at(-1)!.t).toBe(OPEN + T);
  expect(points.at(-2)!.t).toBe(OPEN);
});

test("subscribers are told about every change", async () => {
  const { feed } = makeFeed();
  const listener = vi.fn();
  feed.subscribe(listener);
  feed.start();
  await flush();
  expect(listener).toHaveBeenCalled();
  const before = feed.snapshot();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(feed.snapshot()).not.toBe(before);
});

test("history keeps the live point it arrived after, and wins where both cover one candle", async () => {
  let release!: (points: OIPoint[]) => void;
  const { feed } = makeFeed({ fetchHistory: () => new Promise<OIPoint[]>((r) => { release = r; }) });
  feed.start();
  await flush();
  expect(feed.snapshot().points).toEqual([{ t: OPEN, oi: 12, oiUsdt: 1200 }]);
  release([pt(OPEN - T, 1100), pt(OPEN, 999)]);
  await flush();
  expect(feed.snapshot().points).toEqual([pt(OPEN - T, 1100), pt(OPEN, 999)]);
});

test("without a price there is no live point (it would be in USDT × nothing); it is retried within 2 s, not at the next 10 s tick", async () => {
  let price: number | null = null;
  const { feed } = makeFeed({ getPrice: () => price });
  feed.start();
  await flush();
  expect(feed.snapshot().points.at(-1)!.t).toBe(OPEN - T);
  price = 50;
  await vi.advanceTimersByTimeAsync(2_000);
  expect(feed.snapshot().points.at(-1)).toEqual({ t: OPEN, oi: 12, oiUsdt: 600 });
});

test("a failing live request keeps the last value and tries again at the next tick", async () => {
  const fetchLive = vi.fn().mockResolvedValueOnce({ oi: 12, time: 1 }).mockRejectedValueOnce(new Error("502"))
    .mockResolvedValue({ oi: 15, time: 1 });
  const { feed } = makeFeed({ fetchLive });
  feed.start();
  await flush();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(feed.snapshot().points.at(-1)!.oi).toBe(12);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(feed.snapshot().points.at(-1)!.oi).toBe(15);
});

test("a failed first history load is retried with backoff", async () => {
  const history = vi.fn().mockRejectedValueOnce(new Error("502")).mockResolvedValue([pt(OPEN - T, 1100)]);
  const { feed } = makeFeed({ fetchHistory: history });
  feed.start();
  await flush();
  expect(feed.snapshot().loaded).toBe(false);
  await vi.advanceTimersByTimeAsync(2000);
  expect(feed.snapshot().loaded).toBe(true);
  expect(history).toHaveBeenCalledTimes(2);
});

test("stop ends the polling", async () => {
  const { feed, live } = makeFeed();
  feed.start();
  await flush();
  feed.stop();
  const calls = live.mock.calls.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(live.mock.calls.length).toBe(calls);
});

test("loadOlder asks for the page ending before the oldest point and prepends it", async () => {
  const older = [pt(OPEN - 4 * T, 800), pt(OPEN - 3 * T, 900)];
  const history = vi.fn(async (endTime?: number) => (endTime === undefined ? [pt(OPEN - 2 * T, 1000)] : older));
  const { feed } = makeFeed({ fetchHistory: history });
  feed.start();
  await flush();
  await feed.loadOlder();
  expect(history).toHaveBeenLastCalledWith(OPEN - 2 * T);
  expect(feed.snapshot().points.map((p) => p.t)).toEqual([OPEN - 4 * T, OPEN - 3 * T, OPEN - 2 * T, OPEN]);
  expect(feed.snapshot().exhausted).toBe(false);
});

test("an empty older page means no more data: «нет данных», and no further requests", async () => {
  const history = vi.fn(async (endTime?: number) => (endTime === undefined ? [pt(OPEN - 2 * T, 1000)] : []));
  const { feed } = makeFeed({ fetchHistory: history });
  feed.start();
  await flush();
  await feed.loadOlder();
  expect(feed.snapshot().exhausted).toBe(true);
  await feed.loadOlder();
  expect(history).toHaveBeenCalledTimes(2);
});

test("older than 30 days is never requested: the pane is simply empty there", async () => {
  const old = Date.now() - 30 * DAY + T / 2; // nothing can precede it inside the window
  const history = vi.fn(async (endTime?: number) => (endTime === undefined ? [pt(old, 1000)] : []));
  const { feed } = makeFeed({ fetchHistory: history });
  feed.start();
  await flush();
  await feed.loadOlder();
  expect(history).toHaveBeenCalledTimes(1);
  expect(feed.snapshot().exhausted).toBe(true);
});

test("the oldest point Binance really kept ends the paging without one more request (recorded 30-day edge)", async () => {
  // fixtures/binance/oi-limit-BTCUSDT.json: asked at `recordedAt`, Binance's oldest 5m row was this one
  vi.setSystemTime(limit.recordedAt);
  const oldest = limit.cases.pageReachingBeyond30d.firstRow!.timestamp - T; // aligned to its candle
  const history = vi.fn(async (endTime?: number) => (endTime === undefined ? [pt(oldest, 1000)] : []));
  const { feed } = makeFeed({ fetchHistory: history });
  feed.start();
  await flush();
  await feed.loadOlder();
  expect(history).toHaveBeenCalledTimes(1);
  expect(feed.snapshot().exhausted).toBe(true);
});

test("one older request at a time; a failure pauses further ones for a backoff", async () => {
  let fail = true;
  const history = vi.fn(async (endTime?: number) => {
    if (endTime === undefined) return [pt(OPEN - 2 * T, 1000)];
    if (fail) throw new Error("502");
    return [pt(OPEN - 3 * T, 900)];
  });
  const { feed } = makeFeed({ fetchHistory: history });
  feed.start();
  await flush();
  await Promise.all([feed.loadOlder(), feed.loadOlder()]);
  expect(history).toHaveBeenCalledTimes(2); // the second loadOlder was ignored
  await feed.loadOlder(); // inside the backoff pause
  expect(history).toHaveBeenCalledTimes(2);
  fail = false;
  await vi.advanceTimersByTimeAsync(2000);
  await feed.loadOlder();
  expect(feed.snapshot().points.at(0)!.t).toBe(OPEN - 3 * T);
});

test("older candles are not requested before the first page is in", async () => {
  const { feed, history } = makeFeed({ fetchHistory: vi.fn(() => new Promise<OIPoint[]>(() => {})) });
  feed.start();
  await feed.loadOlder();
  expect(history).toHaveBeenCalledTimes(1); // the first page only, still pending
  expect(history).toHaveBeenCalledWith(undefined);
});

test("a listener may ask for the next older page as soon as one has arrived (the pane does, until the data ends)", async () => {
  const t = OPEN - 2 * T;
  const history = vi.fn(async (endTime?: number) => {
    if (endTime === undefined) return [pt(t, 1000)];
    return endTime > OPEN - 5 * T ? [pt(endTime - T, 900)] : [];
  });
  const { feed } = makeFeed({ fetchHistory: history });
  feed.subscribe(() => void feed.loadOlder());
  feed.start();
  await flush();
  await vi.advanceTimersByTimeAsync(10);
  expect(feed.snapshot().points.map((p) => p.t)).toEqual([OPEN - 5 * T, OPEN - 4 * T, OPEN - 3 * T, OPEN - 2 * T, OPEN]);
  expect(feed.snapshot().exhausted).toBe(true);
});

test("sum: Bybit down empties the pane as «нет данных» and the first page is retried until Bybit is back", async () => {
  const fetchPage = vi.fn<OiFeedOptions["fetchHistory"]>()
    .mockResolvedValueOnce({ points: [], bybit: "unavailable" })
    .mockResolvedValue({ points: [pt(OPEN - T, 2200)], bybit: "ok" });
  const { feed } = makeFeed({ fetchPage, fetchLive: vi.fn(async (): Promise<OiLive> => ({ oi: 30, bybit: "unavailable" })) });
  feed.start();
  await flush();
  expect(feed.snapshot()).toMatchObject({ loaded: true, bybit: "unavailable", bybitLive: "unavailable", points: [] });
  await vi.advanceTimersByTimeAsync(1500);
  expect(fetchPage).toHaveBeenCalledTimes(2);
  expect(feed.snapshot()).toMatchObject({ bybit: "ok", points: [pt(OPEN - T, 2200)] });
  feed.stop();
});

test("sum: a live answer without Bybit adds no point; with Bybit the summed OI is the live point", async () => {
  const fetchLive = vi.fn<OiFeedOptions["fetchLive"]>()
    .mockResolvedValueOnce({ oi: 12, bybit: "unavailable" })
    .mockResolvedValue({ oi: 20, bybit: "ok" });
  const { feed } = makeFeed({ fetchLive });
  feed.start();
  await flush();
  expect(feed.snapshot().points.some((p) => p.t === OPEN)).toBe(false);
  expect(feed.snapshot().bybitLive).toBe("unavailable");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(feed.snapshot().points.at(-1)).toEqual({ t: OPEN, oi: 20, oiUsdt: 2000 });
  expect(feed.snapshot().bybitLive).toBe("ok");
  feed.stop();
});

test("sum: an older page without Bybit is retried later, not taken for the end of the data", async () => {
  const fetchPage = vi.fn<OiFeedOptions["fetchHistory"]>(async (endTime) =>
    endTime === undefined ? { points: [pt(OPEN - 2 * T, 1000)], bybit: "ok" } : { points: [], bybit: "unavailable" });
  const { feed } = makeFeed({ fetchPage });
  feed.start();
  await flush();
  await feed.loadOlder();
  expect(feed.snapshot().exhausted).toBe(false);
  feed.stop();
});

test("sum: Bybit's history unavailable while its stream is fine shows no lone live point", async () => {
  const fetchPage = vi.fn<OiFeedOptions["fetchHistory"]>(async () => ({ points: [], bybit: "unavailable" }));
  const { feed } = makeFeed({ fetchPage, fetchLive: vi.fn(async (): Promise<OiLive> => ({ oi: 30, bybit: "ok" })) });
  feed.start();
  await flush();
  expect(feed.snapshot()).toMatchObject({ bybit: "unavailable", bybitLive: "ok", points: [] });
  feed.stop();
});
