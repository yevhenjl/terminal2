import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordSession, type SocketHandlers, type Target } from "./record-session";

const target: Target = {
  rest: [{ path: "/fapi/v1/klines", params: { symbol: "BTCUSDT", interval: "5m" } }],
  streams: [{ route: "market", name: "btcusdt@kline_5m" }],
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  const sockets: { url: string; handlers: SocketHandlers; closed: boolean }[] = [];
  const fetchJson = vi.fn(async (url: string): Promise<{ status: number; body: unknown }> => (void url, { status: 200, body: [[1]] }));
  const run = (minutes: number, signal?: AbortSignal) =>
    recordSession({
      target, wsBase: "wss://example", restBase: "https://rest", minutes, signal,
      fetchJson,
      openSocket: (url, handlers) => {
        const s = { url, handlers, closed: false };
        sockets.push(s);
        return { close: () => void (s.closed = true) };
      },
      log: () => {},
    });
  return { sockets, fetchJson, run };
}

describe("recordSession", () => {
  it("records the REST responses and every WS message of the targets for the whole duration", async () => {
    const { sockets, fetchJson, run } = setup();
    const done = run(30);
    await vi.advanceTimersByTimeAsync(0);

    expect(sockets.map((s) => s.url)).toEqual(["wss://example/market/ws/btcusdt@kline_5m"]);
    expect(fetchJson).toHaveBeenCalledWith("https://rest/fapi/v1/klines?symbol=BTCUSDT&interval=5m");

    await vi.advanceTimersByTimeAsync(60_000);
    sockets[0].handlers.onMessage('{"e":"kline","n":1}');
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    const recording = await done;

    expect(recording.durationMs).toBe(30 * 60_000);
    expect(recording.rest).toMatchObject([
      { path: "/fapi/v1/klines", params: { symbol: "BTCUSDT", interval: "5m" }, status: 200, body: [[1]] },
    ]);
    expect(recording.ws).toEqual([
      { type: "ws", t: 60_000, stream: "btcusdt@kline_5m", data: { e: "kline", n: 1 } },
    ]);
    expect(sockets[0].closed).toBe(true);
  });

  it("reopens a socket that dropped, so one reset does not end a 30 minute recording", async () => {
    const { sockets, run } = setup();
    const done = run(1);
    await vi.advanceTimersByTimeAsync(0);
    sockets[0].handlers.onClose();
    await vi.advanceTimersByTimeAsync(2000);
    expect(sockets).toHaveLength(2);
    sockets[1].handlers.onMessage('{"n":2}');
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await done).ws).toHaveLength(1);
  });

  it("ignores messages that are not JSON", async () => {
    const { sockets, run } = setup();
    const done = run(1);
    await vi.advanceTimersByTimeAsync(0);
    sockets[0].handlers.onMessage("pong");
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await done).ws).toEqual([]);
  });

  it("stops early and keeps what was recorded when aborted", async () => {
    const { run } = setup();
    const controller = new AbortController();
    const done = run(30, controller.signal);
    await vi.advanceTimersByTimeAsync(5000);
    controller.abort();
    const recording = await done;
    expect(recording.durationMs).toBe(5000);
    expect(recording.rest).toHaveLength(1);
  });

  it("fails and closes its sockets when REST does not answer 200", async () => {
    const { sockets, fetchJson, run } = setup();
    fetchJson.mockResolvedValueOnce({ status: 429, body: { msg: "slow down" } });
    await expect(run(30)).rejects.toThrow(/429/);
    expect(sockets[0].closed).toBe(true);
  });

  it("closes its sockets when the request itself throws", async () => {
    const { sockets, fetchJson, run } = setup();
    fetchJson.mockRejectedValueOnce(new Error("network down"));
    await expect(run(30)).rejects.toThrow(/network down/);
    expect(sockets[0].closed).toBe(true);
  });

  it("stores what a target's transform keeps: a whole-market frame cut to a few symbols", async () => {
    const sockets: { handlers: SocketHandlers }[] = [];
    const run = recordSession({
      target: {
        rest: [{ path: "/t", params: {}, transform: (body) => (body as { s: string }[]).filter((r) => r.s === "A") }],
        streams: [{ route: "market", name: "!miniTicker@arr", transform: (data) => (data as { s: string }[]).filter((r) => r.s === "A") }],
      },
      wsBase: "wss://example", restBase: "https://rest", minutes: 1,
      fetchJson: async () => ({ status: 200, body: [{ s: "A" }, { s: "B" }] }),
      openSocket: (_url, handlers) => (sockets.push({ handlers }), { close: () => {} }),
      log: () => {},
    });
    await vi.advanceTimersByTimeAsync(0);
    sockets[0].handlers.onMessage('[{"s":"A"},{"s":"B"}]');
    await vi.advanceTimersByTimeAsync(60_000);
    const recording = await run;
    expect(recording.rest[0].body).toEqual([{ s: "A" }]);
    expect(recording.ws[0].data).toEqual([{ s: "A" }]);
  });
});
