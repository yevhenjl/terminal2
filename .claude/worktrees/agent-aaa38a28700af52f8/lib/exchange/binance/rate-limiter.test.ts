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

describe("token bucket by weight", () => {
  test("takes the limit from exchangeInfo.rateLimits", async () => {
    const limiter = new RestLimiter();
    limiter.configure(exchangeInfo.rateLimits);
    expect(limiter.state().weightLimit1m).toBe(2400);
    limiter.configure([{ rateLimitType: "REQUEST_WEIGHT", interval: "MINUTE", intervalNum: 1, limit: 1200 }]);
    expect(limiter.state().weightLimit1m).toBe(1200);
  });

  test("grants requests at once while there is weight, then spreads them over the minute", async () => {
    const limiter = new RestLimiter();
    const first = track(limiter.acquire(2400));
    await advance(0);
    expect(first.grantedAt).toBe(0);

    const second = track(limiter.acquire(40)); // the bucket refills 2400 / 60 = 40 per second
    await advance(900);
    expect(second.grantedAt).toBeNull();
    await advance(200);
    expect(second.grantedAt).not.toBeNull();
    expect(second.grantedAt!).toBeGreaterThanOrEqual(1000);
  });

  test("serves waiting requests in order", async () => {
    const limiter = new RestLimiter();
    await limiter.acquire(2400);
    const order: string[] = [];
    void limiter.acquire(40).then(() => order.push("a"));
    void limiter.acquire(1).then(() => order.push("b"));
    await advance(5000);
    expect(order).toEqual(["a", "b"]);
  });

  test("adopts a higher used weight reported by Binance (other consumers of the same IP)", async () => {
    const limiter = new RestLimiter();
    limiter.recordResponse(new Headers({ "X-MBX-USED-WEIGHT-1M": "2300" }));
    expect(limiter.state().usedWeight1m).toBe(2300);
    const big = track(limiter.acquire(500)); // only 100 left in the minute
    await advance(1000);
    expect(big.grantedAt).toBeNull();
    await advance(10_000);
    expect(big.grantedAt).not.toBeNull();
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
    const all = track(limiter.acquire(2400));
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
    await limiter.acquire(2400);
    const queued = track(limiter.acquire(40));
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
