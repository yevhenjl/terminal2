import { describe, expect, test } from "vitest";
import { buildHealth, type HealthInput } from "./health";

const base: HealthInput = {
  now: 1_000_000,
  ws: [{ name: "market", route: "market", status: "open", lastMessageAt: 999_500, streams: 3, drops: 0, lastDropAt: null, lagMs: 300, lagReconnects: 0 }],
  rest: {
    status: "ok", retryAfterSec: 0, resumeAt: null, usedWeight1m: 120, weightLimit1m: 2400, budget1m: 1200, queued: 0,
    futuresData: { used: 4, limit: 1000, windowSec: 300 },
    peakUsedWeight1m: 610, bans418: 0, rateLimited429: 0,
  },
  clock: { offsetMs: 40, rttMs: 120, syncedAt: 990_000, warning: false },
  screener: {
    started: true, symbols: 517, gaps: [], focus: ["BTCUSDT"], candidates: ["ETHUSDT"],
    oiFallback: { symbols: [], requests5m: 0, cap5m: 500 },
    longShort: { symbols: 0, requests5m: 0, cap5m: 200 },
  },
  memory: { rss: 200 * 1024 * 1024, heapUsed: 80 * 1024 * 1024, heapTotal: 120 * 1024 * 1024, newSpace: 8 * 1024 * 1024, external: 5 * 1024 * 1024 },
};

describe("buildHealth (PRD §15 «Наблюдаемость»)", () => {
  test("reports WS status, last message time, used weight, clock offset and memory", () => {
    const h = buildHealth(base);
    expect(h.ws).toEqual([{ name: "market", route: "market", status: "open", lastMessageAt: 999_500, streams: 3, drops: 0, lastDropAt: null, lagMs: 300, lagReconnects: 0 }]);
    expect(h.rest.usedWeight1m).toBe(120);
    expect(h.rest.weightLimit1m).toBe(2400);
    expect(h.clock.offsetMs).toBe(40);
    expect(h.memory).toEqual({ rssMb: 200, heapUsedMb: 80, heapTotalMb: 120, newSpaceMb: 8, externalMb: 5 });
    expect(h.screener).toEqual(base.screener);
    expect(h.time).toBe(1_000_000);
    expect(h.status).toBe("ok");
    expect(h.warnings).toEqual([]);
  });

  test("a clock offset above 1 s is a warning", () => {
    const h = buildHealth({ ...base, clock: { offsetMs: 1500, rttMs: 120, syncedAt: 990_000, warning: true } });
    expect(h.status).toBe("degraded");
    expect(h.warnings).toEqual([expect.stringContaining("1500")]);
  });

  test("a REST ban, a pause and a down WebSocket are warnings too", () => {
    const h = buildHealth({
      ...base,
      rest: { ...base.rest, status: "banned", retryAfterSec: 600, resumeAt: 1_600_000 },
      ws: [{ ...base.ws[0], status: "down" }],
    });
    expect(h.status).toBe("degraded");
    expect(h.warnings).toHaveLength(2);
  });

  test("a WebSocket whose data comes too late is a warning, though it is open", () => {
    const h = buildHealth({ ...base, ws: [{ ...base.ws[0], lagMs: 98_000 }] });
    expect(h.status).toBe("degraded");
    expect(h.warnings).toEqual(["WebSocket market/market is 98 s behind the exchange"]);
  });

  test("a screener engine that is not running is a warning", () => {
    expect(buildHealth({ ...base, screener: { ...base.screener, started: false, symbols: 0 } }).warnings).toEqual([
      expect.stringContaining("screener"),
    ]);
  });

  test("no WebSocket connections on the server yet is fine", () => {
    expect(buildHealth({ ...base, ws: [] }).ws).toEqual([]);
  });
});
