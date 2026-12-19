import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FixtureSocket, fixtureStreamUrl } from "./fixture-socket";

class FakeEventSource {
  static all: FakeEventSource[] = [];
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.all.push(this);
  }
  close() {
    this.closed = true;
  }
}

beforeEach(() => {
  FakeEventSource.all = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

function open(speed = 20) {
  const socket = new FixtureSocket({ speed, EventSource: FakeEventSource as unknown as typeof EventSource });
  const messages: unknown[] = [];
  socket.onmessage = (ev) => messages.push(JSON.parse(String(ev.data)));
  return { socket, messages };
}
const command = (method: string, params?: string[], id = 1) => JSON.stringify({ method, params, id });

describe("fixtureStreamUrl", () => {
  it("points at the replay endpoint with the stream name and the speed", () => {
    expect(fixtureStreamUrl("btcusdt@kline_5m", 5)).toBe("/api/fixtures/stream?stream=btcusdt%40kline_5m&speed=5");
  });
});

describe("FixtureSocket (a fake Binance socket for WsManager)", () => {
  it("opens on the next tick, like a real socket", async () => {
    const socket = new FixtureSocket({ speed: 1, EventSource: FakeEventSource as unknown as typeof EventSource });
    const onopen = vi.fn();
    socket.onopen = onopen;
    expect(onopen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(onopen).toHaveBeenCalledTimes(1);
  });

  it("SUBSCRIBE acks with the command id and starts replaying that stream", async () => {
    const { socket, messages } = open(20);
    socket.send(command("SUBSCRIBE", ["btcusdt@kline_5m"], 7));
    await vi.advanceTimersByTimeAsync(0);
    expect(messages).toEqual([{ result: null, id: 7 }]);
    expect(FakeEventSource.all.map((s) => s.url)).toEqual(["/api/fixtures/stream?stream=btcusdt%40kline_5m&speed=20"]);

    FakeEventSource.all[0].onmessage?.({ data: '{"e":"kline"}' });
    expect(messages.at(-1)).toEqual({ e: "kline" });
  });

  it("does not replay a stream twice when it is subscribed again", async () => {
    const { socket } = open();
    socket.send(command("SUBSCRIBE", ["btcusdt@kline_5m"], 1));
    socket.send(command("SUBSCRIBE", ["btcusdt@kline_5m"], 2));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeEventSource.all).toHaveLength(1);
  });

  it("UNSUBSCRIBE stops that stream; LIST_SUBSCRIPTIONS reports what is left", async () => {
    const { socket, messages } = open();
    socket.send(command("SUBSCRIBE", ["a@kline_5m", "b@kline_5m"], 1));
    socket.send(command("UNSUBSCRIBE", ["a@kline_5m"], 2));
    socket.send(command("LIST_SUBSCRIPTIONS", undefined, 3));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeEventSource.all[0].closed).toBe(true);
    expect(FakeEventSource.all[1].closed).toBe(false);
    expect(messages.at(-1)).toEqual({ result: ["b@kline_5m"], id: 3 });
  });

  it("close() stops every replay", () => {
    const { socket } = open();
    socket.send(command("SUBSCRIBE", ["a@kline_5m", "b@kline_5m"]));
    socket.close();
    expect(FakeEventSource.all.every((s) => s.closed)).toBe(true);
  });

  it("a broken replay stream is reported as a socket error so the manager reconnects", () => {
    const { socket } = open();
    const onerror = vi.fn();
    socket.onerror = onerror;
    socket.send(command("SUBSCRIBE", ["a@kline_5m"]));
    FakeEventSource.all[0].onerror?.();
    expect(onerror).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.all[0].closed).toBe(true);
  });
});
