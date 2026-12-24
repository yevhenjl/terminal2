import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { FakeWsServer } from "./testing/fake-ws-server";
import { backoffDelayMs, BINANCE_PROTOCOL, WsManager } from "./ws-manager";

let server: FakeWsServer;
const quietLog = { info: vi.fn(), warn: vi.fn() };

function setup(random = () => 0.5) {
  const manager = new WsManager({ baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog, random });
  const statuses: string[] = [];
  manager.onStatus((route, status) => statuses.push(`${route}:${status}`));
  return { manager, statuses };
}
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  server = new FakeWsServer();
  quietLog.warn.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("WsManager", () => {
  test("connects to the route of its streams and subscribes in one batch", async () => {
    const { manager } = setup();
    manager.subscribe("market", ["btcusdt@kline_5m", "ethusdt@kline_5m"], () => {});
    manager.subscribe("public", ["btcusdt@depth@100ms"], () => {});
    await advance(100);

    expect(server.live.map((c) => c.route).sort()).toEqual(["market", "public"]);
    expect(server.subscriptionsOf("market")).toEqual(["btcusdt@kline_5m", "ethusdt@kline_5m"]);
    expect(server.subscriptionsOf("public")).toEqual(["btcusdt@depth@100ms"]);
    const market = server.live.find((c) => c.route === "market")!;
    expect(market.sent.filter((m) => m.method === "SUBSCRIBE")).toHaveLength(1);
  });

  test("delivers parsed messages of the route to its listeners", async () => {
    const { manager } = setup();
    const got: unknown[] = [];
    manager.subscribe("market", ["btcusdt@kline_5m"], (m) => got.push(m));
    await advance(100);
    server.push("market", { e: "kline", n: 1 });
    expect(got).toEqual([{ e: "kline", n: 1 }]);
  });

  test("forced disconnect: every subscription is restored within 5 s", async () => {
    const { manager, statuses } = setup();
    manager.subscribe("market", ["btcusdt@kline_5m", "ethusdt@kline_5m"], () => {});
    manager.subscribe("public", ["btcusdt@depth@100ms"], () => {});
    await advance(100);

    server.dropAll();
    expect(server.live).toHaveLength(0);
    expect(manager.getStatus("market")).toBe("reconnecting");

    await advance(5000);
    expect(server.subscriptionsOf("market")).toEqual(["btcusdt@kline_5m", "ethusdt@kline_5m"]);
    expect(server.subscriptionsOf("public")).toEqual(["btcusdt@depth@100ms"]);
    expect(manager.getStatus("market")).toBe("open");
    expect(statuses).toContain("market:reconnecting");
  });

  test("tells listeners about a reconnect, but not about the first connect", async () => {
    const { manager } = setup();
    const reconnected: string[] = [];
    manager.onReconnected((route) => reconnected.push(route));
    manager.subscribe("market", ["btcusdt@kline_5m"], () => {});
    await advance(100);
    expect(reconnected).toEqual([]);
    server.dropAll();
    await advance(5000);
    expect(reconnected).toEqual(["market"]);
  });

  test("health counts connections lost after data, once per outage, not failed retries or a silent first try", async () => {
    const { manager } = setup();
    manager.subscribe("market", ["btcusdt@kline_5m"], () => {});
    await advance(100);
    server.dropAll(); // no data yet: a connection that never worked is not a drop
    await advance(5000);
    expect(manager.health()[0]).toMatchObject({ drops: 0, lastDropAt: null });

    server.push("market", { e: "kline" });
    await advance(10);
    server.refusing = true;
    server.dropAll();
    const droppedAt = Date.now();
    await advance(60_000); // many failed retries: still one outage
    server.refusing = false;
    await advance(40_000);
    expect(manager.health()[0]).toMatchObject({ status: "open", drops: 1, lastDropAt: droppedAt });

    server.push("market", { e: "kline" });
    await advance(10);
    server.dropAll();
    await advance(5000);
    expect(manager.health()[0].drops).toBe(2);

    // reconnected but silent, then lost again: that connection never carried data, so no new drop
    server.dropAll();
    await advance(5000);
    expect(manager.health()[0].drops).toBe(2);
  });

  test("keeps trying while the network is off and recovers when it is back", async () => {
    const { manager } = setup();
    manager.subscribe("market", ["btcusdt@kline_5m"], () => {});
    await advance(100);

    server.refusing = true;
    server.dropAll();
    await advance(60_000);
    expect(server.live).toHaveLength(0);
    expect(manager.getStatus("market")).toBe("down");

    server.refusing = false;
    await advance(40_000); // longest wait is 30 s + 20% jitter
    expect(server.subscriptionsOf("market")).toEqual(["btcusdt@kline_5m"]);
    expect(manager.getStatus("market")).toBe("open");
  });

  test("unsubscribing the last listener of a stream sends UNSUBSCRIBE; shared streams stay", async () => {
    const { manager } = setup();
    const offA = manager.subscribe("market", ["btcusdt@kline_5m", "ethusdt@kline_5m"], () => {});
    manager.subscribe("market", ["btcusdt@kline_5m"], () => {});
    await advance(100);
    offA();
    await advance(100);
    expect(server.subscriptionsOf("market")).toEqual(["btcusdt@kline_5m"]);
  });

  test("subscribe, unsubscribe and subscribe again in one tick opens a single connection", async () => {
    const { manager } = setup();
    manager.subscribe("market", ["btcusdt@kline_5m"], () => {})();
    manager.subscribe("market", ["btcusdt@kline_5m"], () => {});
    await advance(100);
    expect(server.connections).toHaveLength(1);
    expect(server.subscriptionsOf("market")).toEqual(["btcusdt@kline_5m"]);
  });

  test("a route with no streams left closes its connection", async () => {
    const { manager } = setup();
    const off = manager.subscribe("market", ["btcusdt@kline_5m"], () => {});
    await advance(100);
    off();
    await advance(100);
    expect(server.live).toHaveLength(0);
    expect(manager.getStatus("market")).toBe("idle");
  });
});

describe("WsManager hardening", () => {
  test("never sends more than 10 messages in any second, however many streams are subscribed", async () => {
    const { manager } = setup();
    const symbols = Array.from({ length: 2500 }, (_, i) => `s${i}usdt@kline_5m`);
    manager.subscribe("market", symbols, () => {});
    await advance(5000);

    const conn = server.live[0];
    expect(conn.subscriptions.size).toBe(2500);
    expect(conn.sent.length).toBeGreaterThan(10); // chunked, not one giant message
    const t = conn.sentAt;
    for (let i = 0; i + 10 < t.length; i++) expect(t[i + 10] - t[i]).toBeGreaterThanOrEqual(1000);
  });

  test("subscriptions requested before the socket opens go out as one batch", async () => {
    const { manager } = setup();
    manager.subscribe("market", ["a@kline_5m"], () => {});
    manager.subscribe("market", ["b@kline_5m"], () => {});
    await advance(100);
    expect(server.live[0].sent.filter((m) => m.method === "SUBSCRIBE")).toHaveLength(1);
  });

  test("a connection that goes silent for 20 s is declared dead and replaced", async () => {
    const { manager } = setup();
    manager.subscribe("market", ["btcusdt@kline_5m"], () => {});
    await advance(100);
    const first = server.live[0];

    server.silent = true; // alive socket, but nothing arrives any more
    await advance(19_000);
    expect(server.live[0]).toBe(first);

    await advance(2500); // 20 s of silence, then the 1 s backoff
    server.silent = false;
    await advance(3000);
    expect(server.live).toHaveLength(1);
    expect(server.live[0]).not.toBe(first);
    expect(first.open).toBe(false);
    expect(server.subscriptionsOf("market")).toEqual(["btcusdt@kline_5m"]);
  });

  test("a quiet but healthy stream is probed instead of being killed", async () => {
    const { manager } = setup();
    manager.subscribe("market", ["btcusdt@kline_5m"], () => {});
    await advance(100);
    const first = server.live[0];
    await advance(120_000); // the server answers the probes, so the watchdog never fires
    expect(server.live[0]).toBe(first);
    expect(first.sent.filter((m) => m.method === "LIST_SUBSCRIPTIONS").length).toBeGreaterThanOrEqual(5);
  });

  test("reconnects on purpose after 23 h, before Binance cuts the connection at 24 h", async () => {
    const { manager } = setup();
    const reconnected: string[] = [];
    manager.onReconnected((r) => reconnected.push(r));
    manager.subscribe("market", ["btcusdt@kline_5m"], () => {});
    await advance(100);
    const first = server.live[0];

    await advance(23 * 3600 * 1000);
    await advance(100);
    expect(first.open).toBe(false);
    expect(server.live).toHaveLength(1);
    expect(server.subscriptionsOf("market")).toEqual(["btcusdt@kline_5m"]);
    expect(reconnected).toEqual(["market"]);
    // 23 simulated hours fire ~8000 idle probes; on a busy machine that can pass the default 5 s
  }, 30_000);

  describe("data that comes later and later", () => {
    const LAG = DEFAULTS.ws.lag;
    function late(confirmLag?: () => Promise<unknown>) {
      const manager = new WsManager({
        confirmLag,
        baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog,
        lagOf: (m) => { const { E } = m as { E?: number }; return E === undefined ? null : Date.now() - E; },
      });
      manager.subscribe("market", ["!miniTicker@arr"], () => {});
      /** One message a second, each `lagMs` old. */
      const run = async (seconds: number, lagMs: number) => {
        for (let i = 0; i < seconds; i++) {
          server.push("market", { E: Date.now() - lagMs });
          await advance(1000);
        }
      };
      return { manager, run };
    }

    test("the connection is replaced and its subscriptions are restored, though messages never stopped", async () => {
      const { manager, run } = late();
      const reconnected: string[] = [];
      manager.onReconnected((r) => reconnected.push(r));
      await advance(100);
      const first = server.live[0];
      await run(LAG.holdSec, 20_000);
      expect(first.open).toBe(true);
      await run(2, 20_000);
      expect(first.open).toBe(false);
      expect(server.live).toHaveLength(1);
      expect(server.subscriptionsOf("market")).toEqual(["!miniTicker@arr"]);
      expect(reconnected).toEqual(["market"]);
      expect(manager.health()[0]).toMatchObject({ status: "open", lagReconnects: 1, drops: 0 });
    });

    test("a short burst, or a lag within the limit, leaves the connection alone", async () => {
      const { manager, run } = late();
      await advance(100);
      const first = server.live[0];
      for (let i = 0; i < 5; i++) {
        await run(LAG.holdSec - 1, 20_000);
        await run(1, 300);
      }
      await run(60, LAG.maxSec * 1000);
      expect(first.open).toBe(true);
      expect(manager.health()[0]).toMatchObject({ lagMs: LAG.maxSec * 1000 + 1000, lagReconnects: 0 });
    });

    test("late messages with a silence between them are not a lag that lasted", async () => {
      const { manager, run } = late();
      await advance(100);
      for (let i = 0; i < 5; i++) {
        await run(2, 20_000);
        await advance((LAG.holdSec + 1) * 1000);
      }
      expect(manager.health()[0].lagReconnects).toBe(0);
    });

    test("the clocks are compared first: a lag that was only a wrong clock replaces nothing", async () => {
      let wrongBy = 20_000;
      const confirm = vi.fn(async () => { wrongBy = 0; });
      const { manager, run } = late(confirm);
      await advance(100);
      for (let i = 0; i < 30; i++) await run(1, wrongBy);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(manager.health()[0].lagReconnects).toBe(0);
    });

    test("a real lag replaces the connection, also when the comparison fails or never ends", async () => {
      for (const confirm of [async () => { throw new Error("no REST"); }, () => new Promise(() => {})]) {
        const { manager, run } = late(confirm);
        await advance(100);
        await run(LAG.holdSec + LAG.confirmSec + 2, 20_000);
        expect(manager.health()[0].lagReconnects).toBe(1);
        manager.close();
      }
    });

    test("a replacement that cannot connect retries like any lost connection, and the age goes on growing", async () => {
      const { manager, run } = late();
      await advance(100);
      await run(LAG.holdSec, 20_000);
      server.refusing = true;
      await run(1, 20_000);
      await advance(20_000);
      expect(manager.getStatus("market")).not.toBe("open");
      expect(manager.health()[0].lagMs).toBeGreaterThan(40_000);
      server.refusing = false;
      await advance(40_000);
      expect(manager.getStatus("market")).toBe("open");
    });

    test("on a network that stays slow there is at most one new connection in `retrySec`", async () => {
      const { manager, run } = late();
      await advance(100);
      await run(LAG.retrySec * 3, 20_000);
      expect(manager.health()[0].lagReconnects).toBe(3);
    });

    test("the age of the data goes on growing in silence", async () => {
      const { manager, run } = late();
      expect(manager.dataAgeMs("market")).toBeNull();
      await advance(100);
      await run(1, 300);
      expect(manager.dataAgeMs("market")).toBe(1300);
      await advance(3000);
      expect(manager.dataAgeMs("market")).toBe(4300);
    });

    test("messages without a time change nothing", async () => {
      const { manager } = late();
      await advance(100);
      server.push("market", { n: 1 });
      expect(manager.dataAgeMs("market")).toBeNull();
      expect(manager.health()[0].lagMs).toBeNull();
    });
  });

  test("an invalid message is logged and skipped, the stream keeps working", async () => {
    const { manager } = setup();
    const got: unknown[] = [];
    manager.subscribe("market", ["btcusdt@kline_5m"], (m) => got.push(m));
    await advance(100);
    server.push("market", "{ not json");
    server.push("market", { n: 2 });
    expect(quietLog.warn).toHaveBeenCalledTimes(1);
    expect(got).toEqual([{ n: 2 }]);
    expect(server.live).toHaveLength(1);
  });

  test("a throwing listener does not stop the others", async () => {
    const { manager } = setup();
    const got: unknown[] = [];
    manager.subscribe("market", ["a@kline_5m"], () => { throw new Error("boom"); });
    manager.subscribe("market", ["a@kline_5m"], (m) => got.push(m));
    await advance(100);
    server.push("market", { n: 1 });
    expect(got).toEqual([{ n: 1 }]);
    expect(quietLog.warn).toHaveBeenCalledTimes(1);
  });

  test("replies to our own commands are not passed to listeners; a rejected command is logged", async () => {
    const { manager } = setup();
    const got: unknown[] = [];
    manager.subscribe("market", ["a@kline_5m"], (m) => got.push(m));
    await advance(100);
    server.push("market", { result: null, id: 1 });
    server.push("market", { error: { code: 2, msg: "Invalid request" }, id: 2 });
    expect(got).toEqual([]);
    expect(quietLog.warn).toHaveBeenCalledTimes(1);
  });
});

describe("WsManager review fixes", () => {
  test("a route that is down stays down (red) between retries instead of flickering", async () => {
    const { manager, statuses } = setup();
    manager.subscribe("market", ["btcusdt@kline_5m"], () => {});
    await advance(100);
    server.refusing = true;
    server.dropAll();
    await advance(60_000);
    expect(manager.getStatus("market")).toBe("down");
    const from = statuses.lastIndexOf("market:down");
    await advance(120_000);
    expect(statuses.slice(from)).toEqual(["market:down"]);
  });

  test("a first connection that only succeeds after failed attempts still counts as a reconnect", async () => {
    const { manager } = setup();
    server.refusing = true;
    const reconnected: string[] = [];
    manager.onReconnected((r) => reconnected.push(r));
    manager.subscribe("market", ["btcusdt@kline_5m"], () => {});
    await advance(3500); // two refused attempts
    server.refusing = false;
    await advance(10_000);
    expect(manager.getStatus("market")).toBe("open");
    expect(reconnected).toEqual(["market"]);
  });

  test("a socket that cannot even be created is retried, not left stuck", async () => {
    let calls = 0;
    const manager = new WsManager({
      baseUrl: "wss://fake.test", log: quietLog, random: () => 0.5,
      createSocket: (url) => {
        if (calls++ === 0) throw new Error("bad url");
        return server.createSocket(url);
      },
    });
    manager.subscribe("market", ["btcusdt@kline_5m"], () => {});
    await advance(5000);
    expect(manager.getStatus("market")).toBe("open");
  });

  test("backoff is not reset by a mere command reply, only by data", async () => {
    const { manager } = setup();
    manager.subscribe("market", ["btcusdt@kline_5m"], () => {});
    await advance(100); // the SUBSCRIBE ack arrives
    server.dropAll();
    await advance(1200); // attempt 0: 1 s
    server.dropAll(); // dies again right after the ack
    await advance(1500); // had the ack reset the backoff this would already retry after 1 s
    expect(manager.getStatus("market")).toBe("reconnecting");
    await advance(1000); // attempt 1: 2 s
    expect(manager.getStatus("market")).toBe("open");
  });
});

describe("backoffDelayMs (PRD §15)", () => {
  const noJitter = () => 0.5;
  test("doubles from 1 s up to 30 s", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 10].map((n) => backoffDelayMs(n, noJitter))).toEqual(
      [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000],
    );
  });
  test("jitter stays within ±20%", () => {
    expect(backoffDelayMs(2, () => 0)).toBe(3200);
    expect(backoffDelayMs(2, () => 1)).toBe(4800);
  });
});

describe("WsManager command gap", () => {
  test("a protocol with commandGapMs keeps its commands at least that far apart (kline batches, PRD §10.3)", async () => {
    const manager = new WsManager({
      baseUrl: "wss://fake.test", createSocket: server.createSocket, log: quietLog,
      protocol: { ...BINANCE_PROTOCOL, subscribeChunk: 200, commandGapMs: 150 },
    });
    manager.subscribe("market", Array.from({ length: 900 }, (_, i) => `s${i}@kline_15m`), () => {});
    await advance(2000);
    const [conn] = server.live;
    const subs = conn.sent.filter((m) => m.method === "SUBSCRIBE");
    expect(subs.map((m) => m.params!.length)).toEqual([200, 200, 200, 200, 100]);
    for (let i = 1; i < 5; i++) expect(conn.sentAt[i] - conn.sentAt[i - 1]).toBeGreaterThanOrEqual(150);
    manager.close();
  });
});
