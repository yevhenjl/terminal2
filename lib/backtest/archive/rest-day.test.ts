import { expect, test, vi } from "vitest";
import type { BinanceResult } from "@/lib/exchange/binance/rest";
import { DAY_MS } from "./files";
import { RestDays } from "./rest-day";

const DAY = Date.parse("2026-12-23T00:00:00Z");
const row = (t: number) => [t, "10", "12", "9", "11", "5", t + 59_999, "55", 3, "2", "22", "0"];
const answer = (rows: unknown, sentAt: number): BinanceResult => ({ ok: true, response: Response.json(rows), fetchedAt: sentAt, sentAt });
const refusal = (status: number, body: object = {}, headers: Record<string, string> = {}): BinanceResult =>
  ({ ok: false, error: Response.json(body, { status, headers }) });

test("one request for the day; the forming candle is left out, also when our clock is ahead of the close", async () => {
  const request = vi.fn(async () => answer([row(DAY), row(DAY + 60_000), row(DAY + 120_000)], DAY + 120_000 + 3000));
  const candles = await new RestDays({ request }).load("BTCUSDT", "1m", DAY);
  expect(candles.map((c) => c.t)).toEqual([DAY]); // the second one closed 3 s ago by our clock: not sure yet
  expect(request.mock.calls).toEqual([[
    { symbol: "BTCUSDT", interval: "1m", startTime: String(DAY), endTime: String(DAY + DAY_MS - 1), limit: "1440" }, 10,
  ]]);
});

test("a limit is waited out as Binance says, a refusal and a ban are not asked again", async () => {
  const sleep = vi.fn(async () => {});
  const answers = [refusal(429, {}, { "Retry-After": "17" }), answer([row(DAY)], DAY + DAY_MS)];
  expect(await new RestDays({ request: async () => answers.shift()!, sleep }).load("BTCUSDT", "1m", DAY)).toHaveLength(1);
  expect(sleep).toHaveBeenCalledWith(17_000);

  for (const [result, message] of [[refusal(418), "answered 418"], [refusal(502, { status: 451 }), "answered 451"]] as const) {
    const request = vi.fn(async () => result);
    await expect(new RestDays({ request, sleep }).load("BTCUSDT", "1m", DAY)).rejects.toThrow(message);
    expect(request).toHaveBeenCalledOnce();
  }
});

test("a delisted symbol has no candles", async () => {
  for (const code of [-1121, -1122]) {
    const request = async () => refusal(502, { status: 400, code });
    expect(await new RestDays({ request }).load("GONEUSDT", "1m", DAY)).toEqual([]);
  }
});

test("candles of another day are left out; closed is judged by the time the request left", async () => {
  const request = async (): Promise<BinanceResult> => ({
    ok: true, response: Response.json([row(DAY - 60_000), row(DAY), row(DAY + 60_000)]), sentAt: DAY + 90_000, fetchedAt: DAY + 600_000,
  });
  expect((await new RestDays({ request }).load("BTCUSDT", "1m", DAY)).map((c) => c.t)).toEqual([DAY]);
});

test("a failing Binance is asked four times, then it is an error", async () => {
  const request = vi.fn(async () => refusal(502));
  await expect(new RestDays({ request, sleep: async () => {} }).load("BTCUSDT", "1m", DAY)).rejects.toThrow("answered 502");
  expect(request).toHaveBeenCalledTimes(4);
});

test("stays within its share of the weight limit, and a failed day does not hold up the next", async () => {
  let now = DAY;
  const sentAt: number[] = [];
  const days = new RestDays({
    request: async () => { sentAt.push(now); return sentAt.length === 1 ? refusal(418) : answer([], now); },
    weightLimit: () => 100, // 20 of it for us: two days of 1m
    now: () => now,
    sleep: async (ms) => { now += ms; },
  });
  const loads = await Promise.allSettled(Array.from({ length: 5 }, () => days.load("BTCUSDT", "1m", DAY)));
  expect(loads.map((l) => l.status)).toEqual(["rejected", "fulfilled", "fulfilled", "fulfilled", "fulfilled"]);
  expect(sentAt.map((t) => t - DAY)).toEqual([0, 0, 60_000, 60_000, 120_000]);
});
