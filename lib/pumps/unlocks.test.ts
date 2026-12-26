import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, test, vi } from "vitest";
import { migrate } from "@/lib/db/migrate";
import { CoinGecko } from "./coingecko";
import { DAY_MS } from "./series";
import { coinOf, UnlockService, type UnlockServiceOptions } from "./unlock-service";
import { parseUnlocks, UnlockFile, type DatedUnlock } from "./unlock-file";
import { nextUnlock, supplyJumps } from "./unlocks";

const FIRST = 20_000;
/** `days` days of supply that grows by `share` on each of the `at` days. */
const supplyOf = (days: number, at: readonly number[], share = 0.03) =>
  Array.from({ length: days }, (_, i) => 1000 * (1 + share) ** at.filter((d) => d <= i).length);

test("a jump that stays is an unlock; a spike, a small step and a tenfold correction are not", () => {
  expect(supplyJumps(supplyOf(60, [20]), FIRST)).toEqual([{ day: FIRST + 20, share: expect.closeTo(0.03) }]);
  expect(supplyJumps(supplyOf(60, []).map((x, i) => (i === 20 ? x * 1.5 : x)), FIRST)).toEqual([]);
  expect(supplyJumps(supplyOf(60, [20], 0.005), FIRST)).toEqual([]);
  expect(supplyJumps(supplyOf(60, [20], 9), FIRST)).toEqual([]);
});

test("steps within 5 days are one unlock; one of the last week is not confirmed yet; a missing day does no harm", () => {
  expect(supplyJumps(supplyOf(60, [20, 23]), FIRST).map((j) => j.day)).toEqual([FIRST + 20]);
  expect(supplyJumps(supplyOf(60, [55]), FIRST)).toEqual([]);
  expect(supplyJumps(supplyOf(60, [20]).map((x, i) => (i === 26 ? NaN : x)), FIRST)).toHaveLength(1);
});

test("a monthly rhythm gives the next date, shown from 14 days before until it passes", () => {
  const jumps = [0, 30, 61, 91].map((d) => ({ day: FIRST + d, share: 0.031 }));
  const at = (day: number) => nextUnlock(jumps, (FIRST + day) * DAY_MS + 1);
  expect(at(105)).toBeNull();
  expect(at(106)).toEqual({ ts: (FIRST + 120) * DAY_MS, sharePct: expect.closeTo(3.1), estimated: true });
  expect(at(120)).not.toBeNull();
  expect(at(121)).toBeNull();
  expect(nextUnlock(jumps.slice(1), (FIRST + 115) * DAY_MS)).toBeNull(); // two gaps are no rhythm yet
  expect(nextUnlock([], 0)).toBeNull();
});

test("the coin and the number of its units behind a contract", () => {
  expect(coinOf("1000PEPEUSDT")).toEqual({ ticker: "PEPE", units: 1000 });
  expect(coinOf("1000000MOGUSDT")).toEqual({ ticker: "MOG", units: 1_000_000 });
  expect(coinOf("龙虾USDT")).toEqual({ ticker: "龙虾", units: 1 });
});

test("the key is sent in a header only, and an error does not carry it", async () => {
  const fetcher = vi.fn(async () => new Response("no", { status: 429 }));
  await expect(new CoinGecko("secret-key", fetcher as unknown as typeof fetch).dailySupply("a b")).rejects.toThrow(/^CoinGecko answered 429$/);
  const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toContain("/coins/a%20b/market_chart");
  expect(url).not.toContain("secret-key");
  expect(init.headers).toEqual({ "x-cg-demo-api-key": "secret-key" });
});

test("supply by day is market cap / price; a day without either is unknown", async () => {
  const body = { prices: [[0, 2], [DAY_MS, 2], [3 * DAY_MS, 4]], market_caps: [[0, 200], [DAY_MS, 0], [3 * DAY_MS + 5000, 480]] };
  const source = new CoinGecko("k", (async () => Response.json(body)) as unknown as typeof fetch);
  expect(await source.dailySupply("x")).toEqual({ firstDay: 0, supply: [100, NaN, NaN, 120] });
});

function service(supply = supplyOf(100, [1, 31, 61, 91])) {
  const db = new Database(":memory:");
  migrate(db);
  const clock = { now: (FIRST + 100) * DAY_MS };
  const source = {
    idsByTicker: vi.fn(async () => new Map([["AAA", ["fake-a", "real-a", "tiny-a"]], ["PEPE", ["pepe"]]])),
    markets: vi.fn(async () => [
      { id: "fake-a", price: 9, volume: 1e9 }, { id: "tiny-a", price: 1.01, volume: 10 }, { id: "real-a", price: 1.02, volume: 1e6 }, { id: "pepe", price: 0.001, volume: 1 },
    ]),
    dailySupply: vi.fn(async (id: string) => ({ firstDay: FIRST, supply: id ? supply : [] })),
  };
  const log = { info: vi.fn(), warn: vi.fn() };
  const make = (s: UnlockServiceOptions["source"] = source, dates: DatedUnlock[] = []) => new UnlockService({
    dated: { of: (symbol) => (symbol === "AAAUSDT" ? dates : []) }, db: () => db, source: s, now: () => clock.now, log, wait: async () => {},
  });
  return { make, source, clock, log };
}
const COINS = [{ symbol: "AAAUSDT", price: 1 }, { symbol: "1000PEPEUSDT", price: 1 }, { symbol: "ZZZUSDT", price: 5 }];

test("a coin is found by ticker and price, asked for once a week, and kept over a restart", async () => {
  const { make, source, clock } = service();
  const first = make();
  await first.refresh(COINS);
  expect(source.dailySupply.mock.calls).toEqual([["real-a"], ["pepe"]]);
  await first.refresh(COINS);
  await make().refresh(COINS);
  expect(source.dailySupply).toHaveBeenCalledTimes(2);
  clock.now += 7 * DAY_MS;
  await make().refresh(COINS);
  expect(source.dailySupply).toHaveBeenCalledTimes(4);
  expect(source.markets).toHaveBeenCalledTimes(1); // only the coin not found before is looked up, and no other has its ticker
});

test("the unlock is read from what is stored; without a key there is none", async () => {
  const { make, clock } = service(supplyOf(110, [1, 31, 61, 91]));
  clock.now = (FIRST + 110) * DAY_MS;
  await make().refresh(COINS);
  expect(make().unlockOf("AAAUSDT")).toEqual({ ts: (FIRST + 120) * DAY_MS, sharePct: expect.closeTo(3), estimated: true });
  expect(make().unlockOf("ZZZUSDT")).toBeNull();
  expect(make(null).unlockOf("AAAUSDT")).toBeNull();
});

test("a failure ends the round with one warning; the next round goes on from there", async () => {
  let down = true;
  const { make, source, log } = service();
  source.dailySupply.mockImplementation(async (id) => {
    if (down && id === "pepe") throw new Error("CoinGecko answered 429");
    return { firstDay: FIRST, supply: supplyOf(100, [20]) };
  });
  const unlocks = make();
  await unlocks.refresh(COINS);
  expect(log.warn).toHaveBeenCalledTimes(1);
  down = false;
  source.dailySupply.mockClear();
  await unlocks.refresh(COINS);
  expect(source.dailySupply.mock.calls).toEqual([["pepe"]]);
});

test("a written date goes before the estimate, the next one after it has passed, and needs no key", async () => {
  const { make, clock } = service(supplyOf(110, [1, 31, 61, 91]));
  clock.now = (FIRST + 110) * DAY_MS;
  await make().refresh(COINS);
  const dates = [{ day: FIRST + 100, sharePct: 1 }, { day: FIRST + 113, sharePct: null }];
  const written = { ts: (FIRST + 113) * DAY_MS, sharePct: null, estimated: false };
  expect(make(undefined, dates).unlockOf("AAAUSDT")).toEqual(written);
  expect(make(null, dates).unlockOf("AAAUSDT")).toEqual(written);
  expect(make(undefined, dates.slice(0, 1)).unlockOf("AAAUSDT")?.estimated).toBe(true);
});

test("the file of dates: comments, order, tickers with or without USDT, and lines that make no sense", () => {
  const { unlocks, bad } = parseUnlocks("# note\n\nsahara, 2026-12-26, 3.14\r\nSAHARAUSDT,2026-01-26\nX,2026-02-31,1\nY,26.12.2026\nZ,2026-12-26,-1\n,2026-12-26");
  const day = (s: string) => Date.parse(s) / DAY_MS;
  expect([...unlocks]).toEqual([["SAHARAUSDT", [{ day: day("2026-01-26"), sharePct: null }, { day: day("2026-12-26"), sharePct: 3.14 }]]]);
  expect(bad).toEqual([5, 6, 7, 8]);
});

test("the file is read again when it changes, and need not exist", () => {
  const path = join(mkdtempSync(join(tmpdir(), "unlocks-")), "unlocks.csv");
  const log = { info: vi.fn(), warn: vi.fn() };
  const file = new UnlockFile(path, log);
  expect(file.of("AUSDT")).toEqual([]);
  writeFileSync(path, "A,2026-12-26,2\nbroken");
  expect(file.of("AUSDT")).toHaveLength(1);
  expect(file.of("BUSDT")).toEqual([]);
  expect(log.warn).toHaveBeenCalledTimes(1);
  writeFileSync(path, "B,2026-12-26");
  utimesSync(path, new Date(), new Date(Date.now() + 5000));
  expect([file.of("AUSDT").length, file.of("BUSDT").length]).toEqual([0, 1]);
});
