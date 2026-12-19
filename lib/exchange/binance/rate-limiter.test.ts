import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import exchangeInfo from "@/fixtures/binance/exchangeInfo-trimmed.json";
import { parseRateLimits, RestBannedError, RestLimiter } from "./rate-limiter";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Resolves to the time (ms since start) at which `acquire` was granted, or "pending". */
function track(p: Promise<void>) {
  const out = { grantedAt: null as number | null, error: null as unknown };
  const t0 = Date.now();
  p.then(() => (out.grantedAt = Date.now() - t0), (e) => (out.error = e));
  return out;
}
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("budget: at most 50% of the Binance weight limit in any minute (PRD §15)", () => {
  const MINUTE = { rateLimitType: "REQUEST_WEIGHT", interval: "MINUTE", intervalNum: 1 } as const;

  test("the budget is half of the limit from exchangeInfo and is reported next to it", () => {
    const limiter = new RestLimiter();
    expect(limiter.state()).toMatchObject({ weightLimit1m: 2400, budget1m: 1200 });
    limiter.configure(exchangeInfo.rateLimits);
    expect(limiter.state()).toMatchObject({ weightLimit1m: 2400, budget1m: 1200 });
    limiter.configure([{ ...MINUTE, limit: 1000 }]);
    expect(limiter.state()).toMatchObject({ weightLimit1m: 1000, budget1m: 500 });
  });

  test("a burst after idle gets the whole budget at once, the rest waits for it to leave the minute", async () => {
    const limiter = new RestLimiter();
    const burst = track(limiter.acquire(1200));
    const over = track(limiter.acquire(1));
    await advance(0);
    expect(burst.grantedAt).toBe(0);
    expect(over.grantedAt).toBeNull();
    await advance(59_000);
    expect(over.grantedAt).toBeNull();
    await advance(1100);
    expect(over.grantedAt).not.toBeNull();
  });

  test("the weight granted in any 60 s window never passes the budget", async () => {
    const limiter = new RestLimiter();
    const grants: { at: number; weight: number }[] = [];
    const t0 = Date.now();
    for (let i = 0; i < 300; i++) void limiter.acquire(20).then(() => grants.push({ at: Date.now() - t0, weight: 20 }));
    await advance(360_000); // 6000 weight at 1200 a minute
    expect(grants.length).toBe(300);
    for (const { at } of grants) {
      const inWindow = grants.filter((g) => g.at >= at && g.at < at + 60_000).reduce((n, g) => n + g.weight, 0);
      expect(inWindow).toBeLessThanOrEqual(1200);
    }
  });

  test("a slow trickle is never held back", async () => {
    const limiter = new RestLimiter();
    for (let i = 0; i < 30; i++) {
      const t = track(limiter.acquire(20));
      await advance(0);
      expect(t.grantedAt).toBe(0);
      await advance(2000); // 600 weight a minute, half of the budget
    }
  });

  test("the budget follows a limit that exchangeInfo changes", async () => {
    const limiter = new RestLimiter();
    limiter.configure([{ ...MINUTE, limit: 1200 }]);
    const ok = track(limiter.acquire(600));
    const over = track(limiter.acquire(10));
    await advance(0);
    expect(ok.grantedAt).toBe(0);
    expect(over.grantedAt).toBeNull();
  });

  test("a smaller limit arriving while a heavy request waits does not strand it", async () => {
    const limiter = new RestLimiter();
    await limiter.acquire(1200);
    const heavy = track(limiter.acquire(1200));
    limiter.configure([{ ...MINUTE, limit: 1000 }]); // budget 500 now
    await advance(61_000);
    expect(heavy.grantedAt).not.toBeNull();
  });

  test("the start-up loads of one session fit into the budget at once", async () => {
    const limiter = new RestLimiter();
    // exchangeInfo 1, ticker/24hr 40, fundingInfo 1, klines of a few symbols (1-10 each), depth 20
    const loads = [1, 40, 1, 5, 5, 5, 2, 2, 10, 20];
    const all = loads.map((w) => track(limiter.acquire(w)));
    await advance(0);
    expect(all.every((t) => t.grantedAt === 0)).toBe(true);
  });

  test("a request heavier than the whole budget is clamped, so it still goes", async () => {
    const limiter = new RestLimiter();
    const heavy = track(limiter.acquire(5000));
    await advance(0);
    expect(heavy.grantedAt).toBe(0);
  });

  test("Binance's own count of used weight is held against the budget, not the limit", async () => {
    const limiter = new RestLimiter();
    limiter.recordResponse(new Headers({ "X-MBX-USED-WEIGHT-1M": "1100" }));
    const fits = track(limiter.acquire(100));
    const over = track(limiter.acquire(10));
    await advance(0);
    expect(fits.grantedAt).toBe(0);
    expect(over.grantedAt).toBeNull();
    await advance(60_000); // the report is a minute old: Binance's counter has reset
    expect(over.grantedAt).not.toBeNull();
  });

  test("weight 0 requests never wait for the budget, even when Binance reports more used than the budget", async () => {
    const limiter = new RestLimiter();
    limiter.recordResponse(new Headers({ "X-MBX-USED-WEIGHT-1M": "1500" }));
    const funding = track(limiter.acquire(0));
    await advance(0);
    expect(funding.grantedAt).toBe(0);
  });

  test("weight-0 /futures/data/* requests never wait for the budget", async () => {
    const limiter = new RestLimiter();
    await limiter.acquire(1200);
    const oi = track(limiter.acquire(0, "futuresData"));
    await advance(0);
    expect(oi.grantedAt).toBe(0);
  });
});

describe("queue", () => {
  test("serves waiting requests in order", async () => {
    const limiter = new RestLimiter();
    await limiter.acquire(1200);
    const order: string[] = [];
    void limiter.acquire(20).then(() => order.push("a"));
    void limiter.acquire(1).then(() => order.push("b"));
    await advance(61_000);
    expect(order).toEqual(["a", "b"]);
  });

  test("a response without the header leaves the used weight alone", () => {
    const limiter = new RestLimiter();
    limiter.recordResponse(new Headers({ "X-MBX-USED-WEIGHT-1M": "17" }));
    limiter.recordResponse(new Headers());
    expect(limiter.state().usedWeight1m).toBe(17);
  });
});

describe("/futures/data/* has its own counter (1000 per 5 minutes, weight 0)", () => {
  test("does not spend weight", async () => {
    const limiter = new RestLimiter();
    for (let i = 0; i < 10; i++) await limiter.acquire(0, "futuresData");
    const all = track(limiter.acquire(1200));
    await advance(0);
    expect(all.grantedAt).toBe(0);
  });

  test("the 1001st request in 5 minutes waits for the oldest to leave the window", async () => {
    const limiter = new RestLimiter();
    for (let i = 0; i < 1000; i++) await limiter.acquire(0, "futuresData");
    expect(limiter.state().futuresData.used).toBe(1000);

    const extra = track(limiter.acquire(0, "futuresData"));
    await advance(299_000);
    expect(extra.grantedAt).toBeNull();
    await advance(2000);
    expect(extra.grantedAt).not.toBeNull();
    expect(limiter.state().futuresData.used).toBeLessThanOrEqual(1000);
  });

  test("does not hold up weighted requests while it waits", async () => {
    const limiter = new RestLimiter();
    for (let i = 0; i < 1000; i++) await limiter.acquire(0, "futuresData");
    void limiter.acquire(0, "futuresData");
    const klines = track(limiter.acquire(5));
    await advance(0);
    expect(klines.grantedAt).toBe(0);
  });
});

describe("HTTP 429: pause", () => {
  test("requests wait for Retry-After and then go through", async () => {
    const limiter = new RestLimiter();
    limiter.onRateLimited(429, 30);
    expect(limiter.state().status).toBe("paused");

    const waiting = track(limiter.acquire(1));
    await advance(29_000);
    expect(waiting.grantedAt).toBeNull();
    await advance(2000);
    expect(waiting.grantedAt).not.toBeNull();
    expect(limiter.state().status).toBe("ok");
  });

  test("falls back to the default back-off without Retry-After", () => {
    const limiter = new RestLimiter();
    limiter.onRateLimited(429, null);
    expect(limiter.state().retryAfterSec).toBe(60);
  });
});

describe("HTTP 418: full stop", () => {
  test("rejects new and queued requests and reports the banner state", async () => {
    const limiter = new RestLimiter();
    await limiter.acquire(1200);
    const queued = track(limiter.acquire(20));
    limiter.onRateLimited(418, 600);

    await advance(0);
    expect(queued.error).toBeInstanceOf(RestBannedError);
    await expect(limiter.acquire(1)).rejects.toBeInstanceOf(RestBannedError);

    const state = limiter.state();
    expect(state.status).toBe("banned");
    expect(state.retryAfterSec).toBe(600);
    expect(state.resumeAt).toBe(Date.now() + 600_000);
  });

  test("lifts itself when the ban expires", async () => {
    const limiter = new RestLimiter();
    limiter.onRateLimited(418, 120);
    await advance(121_000);
    expect(limiter.state().status).toBe("ok");
    await expect(limiter.acquire(1)).resolves.toBeUndefined();
  });

  test("a ban without Retry-After lasts at least 2 minutes", () => {
    const limiter = new RestLimiter();
    limiter.onRateLimited(418, null);
    expect(limiter.state().retryAfterSec).toBe(120);
  });

  test("a pause never shortens a ban", () => {
    const limiter = new RestLimiter();
    limiter.onRateLimited(418, 600);
    limiter.onRateLimited(429, 5);
    expect(limiter.state().status).toBe("banned");
  });
});

describe("parseRateLimits", () => {
  test("reads rateLimits from an exchangeInfo response", () => {
    expect(parseRateLimits(exchangeInfo)).toContainEqual(
      { rateLimitType: "REQUEST_WEIGHT", interval: "MINUTE", intervalNum: 1, limit: 2400 },
    );
  });
  test("returns an empty list for anything else, so the defaults stay", () => {
    expect(parseRateLimits({ rateLimits: "no" })).toEqual([]);
    expect(parseRateLimits(null)).toEqual([]);
  });
});

test("the reported used weight is shown for the minute it was reported in, then reads 0", async () => {
  vi.useFakeTimers();
  const limiter = new RestLimiter();
  limiter.recordResponse(new Headers({ "X-MBX-USED-WEIGHT-1M": "439" }));
  await vi.advanceTimersByTimeAsync(59_000);
  expect(limiter.state().usedWeight1m).toBe(439);
  await vi.advanceTimersByTimeAsync(1000);
  expect(limiter.state().usedWeight1m).toBe(0);
  vi.useRealTimers();
});

describe("counters for the 24 h run (PRD §15)", () => {
  test("keep the highest reported weight after the minute it was reported in", async () => {
    const limiter = new RestLimiter();
    limiter.recordResponse(new Headers({ "X-MBX-USED-WEIGHT-1M": "439" }));
    limiter.recordResponse(new Headers({ "X-MBX-USED-WEIGHT-1M": "12" }));
    await advance(61_000);
    expect(limiter.state()).toMatchObject({ usedWeight1m: 0, peakUsedWeight1m: 439 });
  });

  test("count 418 and 429 answers", () => {
    const limiter = new RestLimiter();
    expect(limiter.state()).toMatchObject({ bans418: 0, rateLimited429: 0 });
    limiter.onRateLimited(429, 1);
    limiter.onRateLimited(429, 1);
    limiter.onRateLimited(418, 1);
    expect(limiter.state()).toMatchObject({ bans418: 1, rateLimited429: 2 });
  });
});
