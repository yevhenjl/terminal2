import { DEFAULTS } from "@/config/defaults";
import { consoleLogger, type Logger } from "@/lib/log";

/** Binance USDⓈ-M WebSocket routes (PRD §2): high-frequency book data vs everything else. */
export type WsRoute = "public" | "market";

/** The parts of the wire protocol that differ between exchanges (Binance by default, Bybit V5 for OI). */
export interface WsProtocol {
  /** Socket URL of a route. */
  url(baseUrl: string, route: string): string;
  /** One SUBSCRIBE / UNSUBSCRIBE command for a chunk of streams. */
  command(op: "subscribe" | "unsubscribe", streams: string[], id: number): string;
  /** Streams per command. */
  subscribeChunk: number;
  /** An application-level message that makes the exchange answer: keeps a quiet connection observably alive. */
  probe(id: number): string;
  /**
   * Bybit wants its ping every 20 s whatever the traffic; Binance only needs the idle probe. When set, the
   * probe goes out on this fixed period instead of after `ws.idleProbeSec` of silence.
   */
  heartbeatSec?: number;
  /** Least time between two commands on one connection (PRD §10.3: kline batches «с паузой ≥ 150 мс»). */
  commandGapMs?: number;
  /** Null for data; otherwise the message answers one of our commands, rejected or not, with its id when it carries one. */
  reply(message: unknown): { rejected: boolean; id?: number } | null;
}

/** Binance USDⓈ-M: `/<route>/ws`, `{ method, params, id }`, replies `{ result | error, id }`. */
export const BINANCE_PROTOCOL: WsProtocol = {
  url: (baseUrl, route) => `${baseUrl.replace(/\/$/, "")}/${route}/ws`,
  command: (op, params, id) => JSON.stringify({ method: op === "subscribe" ? "SUBSCRIBE" : "UNSUBSCRIBE", params, id }),
  subscribeChunk: DEFAULTS.ws.subscribeChunk,
  probe: (id) => JSON.stringify({ method: "LIST_SUBSCRIPTIONS", id }),
  reply: (message) => {
    if (typeof message !== "object" || message === null || !("id" in message)) return null;
    if (!("result" in message || "error" in message)) return null;
    const { id } = message as { id: unknown };
    return { rejected: "error" in message, ...(typeof id === "number" && { id }) };
  },
};

/**
 * `idle`: nothing subscribed, no connection. `connecting`: first attempt. `open`: socket is up.
 * `reconnecting`: the connection was lost and retries are scheduled. `down`: still failing after
 * `ws.downAfterAttempts` tries in a row (the red state of the indicator).
 */
export type WsStatus = "idle" | "connecting" | "open" | "reconnecting" | "down";

/** The slice of a WebSocket the manager relies on: the browser one, Node's, or a test fake. */
export interface WsSocket {
  onopen: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
  send(data: string): void;
  close(): void;
}

export type WsListener = (message: unknown) => void;

export interface WsManagerOptions {
  /** Base without the route, e.g. `wss://fstream.binance.com`. */
  baseUrl: string;
  createSocket: (url: string) => WsSocket;
  log?: Logger;
  /** Source of jitter in [0, 1); injectable for tests. */
  random?: () => number;
  /** Wire protocol; Binance by default. */
  protocol?: WsProtocol;
  /**
   * How late a data message came, ms; null when it does not say. With it a connection that falls behind (`ws.lag`) is
   * replaced; the watchdog cannot see that, the messages keep coming.
   */
  lagOf?: (message: unknown) => number | null;
  /** Runs before a late connection is replaced, e.g. to compare the clocks again; it goes only if its data is still late after. */
  confirmLag?: () => Promise<unknown>;
}

/** What `/api/health` reports per route (PRD §15 «Наблюдаемость»). */
export interface WsRouteHealth<R extends string = WsRoute> {
  route: R;
  status: WsStatus;
  lastMessageAt: number | null;
  streams: number;
  /** Connections that carried data and then were lost (not the failed attempts after one, not planned reconnects). */
  drops: number;
  lastDropAt: number | null;
  /** How old the newest data is by the exchange's clock, ms, silence included; null when unknown (`lagOf`). */
  lagMs: number | null;
  /** Connections replaced because their data came too late (`ws.lag`); not among the drops. */
  lagReconnects: number;
}

const CFG = DEFAULTS.ws;

/** Delay before reconnect attempt `attempt` (0-based): 1, 2, 4 … 30 s, each ±20% (PRD §15). */
export function backoffDelayMs(attempt: number, random: () => number = Math.random): number {
  const { initial, factor, max, jitterFrac } = CFG.reconnectBackoffMs;
  const base = Math.min(initial * factor ** attempt, max);
  return Math.round(base * (1 + jitterFrac * (2 * random() - 1)));
}

interface Route<R extends string> {
  route: R;
  status: WsStatus;
  socket: WsSocket | null;
  /** Number of listeners per stream; the keys are what the server must be subscribed to. */
  streams: Map<string, number>;
  listeners: Set<WsListener>;
  /** Streams the current socket has been told to subscribe to. */
  onServer: Set<string>;
  /** Subscribe commands awaiting their reply: id → streams. */
  pending: Map<number, string[]>;
  attempt: number;
  /** Set by a lost connection, cleared by the next data message; makes the next open count as a reconnect. */
  failedSinceData: boolean;
  connectedBefore: boolean;
  drops: number;
  lastDropAt: number | null;
  /** The current connection has delivered data: only such a connection counts as a drop when it is lost. */
  dataSeen: boolean;
  lastMessageAt: number | null;
  /** How late the newest message that says so was, ms, and when it came. */
  lagMs: number | null;
  lagAt: number;
  /** Since when the data of this connection has come too late; null when it is on time. */
  lateSince: number | null;
  /** `confirmLag` for this lag: not asked, running, or done. */
  lagConfirm: "none" | "running" | "done";
  lagReconnects: number;
  lagReconnectAt: number;
  /** Outgoing messages waiting for a free slot in the per-second budget. */
  queue: string[];
  sentAt: number[];
  nextId: number;
  reconnectTimer: Timer | null;
  syncTimer: Timer | null;
  sendTimer: Timer | null;
  watchdogTimer: Timer | null;
  probeTimer: Timer | null;
  heartbeatTimer: Timer | null;
  plannedTimer: Timer | null;
}

type Timer = ReturnType<typeof setTimeout>;

/**
 * One manager for browser and server (PRD §15 «Надёжность»): a lazy connection per route,
 * batched SUBSCRIBE / UNSUBSCRIBE, reconnect with backoff and resubscription.
 */
export class WsManager<R extends string = WsRoute> {
  private readonly routes = new Map<R, Route<R>>();
  private readonly statusListeners = new Set<(route: R, status: WsStatus) => void>();
  private readonly reconnectListeners = new Set<(route: R) => void>();
  private readonly log: Logger;
  private readonly random: () => number;
  private readonly protocol: WsProtocol;

  constructor(private readonly opts: WsManagerOptions) {
    this.log = opts.log ?? consoleLogger;
    this.random = opts.random ?? Math.random;
    this.protocol = opts.protocol ?? BINANCE_PROTOCOL;
  }

  /** Listens to every message of `route` and keeps `streams` subscribed until the returned function runs. */
  subscribe(route: R, streams: string[], listener: WsListener): () => void {
    const r = this.route(route);
    r.listeners.add(listener);
    for (const s of streams) r.streams.set(s, (r.streams.get(s) ?? 0) + 1);
    if (r.status === "idle") this.connectSoon(r);
    else this.scheduleSync(r);

    let active = true;
    return () => {
      if (!active) return;
      active = false;
      r.listeners.delete(listener);
      for (const s of streams) {
        const n = (r.streams.get(s) ?? 1) - 1;
        if (n <= 0) r.streams.delete(s);
        else r.streams.set(s, n);
      }
      if (r.streams.size === 0) this.goIdle(r);
      else this.scheduleSync(r);
    };
  }

  onStatus(fn: (route: R, status: WsStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  /** Fires after a lost connection came back and its subscriptions were re-sent. */
  onReconnected(fn: (route: R) => void): () => void {
    this.reconnectListeners.add(fn);
    return () => this.reconnectListeners.delete(fn);
  }

  getStatus(route: R): WsStatus {
    return this.routes.get(route)?.status ?? "idle";
  }

  health(): WsRouteHealth<R>[] {
    return [...this.routes.values()].map((r) => ({
      route: r.route, status: r.status, lastMessageAt: r.lastMessageAt, streams: r.streams.size,
      drops: r.drops, lastDropAt: r.lastDropAt,
      lagMs: this.dataAgeMs(r.route), lagReconnects: r.lagReconnects,
    }));
  }

  /** How late the newest message of `route` that says so came, ms; null when unknown (`lagOf`). */
  lagMs(route: R): number | null {
    return this.routes.get(route)?.lagMs ?? null;
  }

  /** How old the newest data of `route` is by the exchange's clock, ms, silence included; null when unknown (`lagOf`). */
  dataAgeMs(route: R): number | null {
    const r = this.routes.get(route);
    return !r || r.lagMs === null ? null : r.lagMs + Date.now() - r.lagAt;
  }

  /** Closes every connection and stops all timers. */
  close(): void {
    for (const r of this.routes.values()) {
      r.streams.clear();
      r.listeners.clear();
      this.goIdle(r);
    }
  }

  private route(route: R): Route<R> {
    let r = this.routes.get(route);
    if (!r) {
      r = {
        route, status: "idle", socket: null, streams: new Map(), listeners: new Set(), onServer: new Set(), pending: new Map(),
        attempt: 0, failedSinceData: false, connectedBefore: false, drops: 0, lastDropAt: null, dataSeen: false, lastMessageAt: null,
        lagMs: null, lagAt: 0, lateSince: null, lagConfirm: "none", lagReconnects: 0, lagReconnectAt: -Infinity, queue: [], sentAt: [], nextId: 1,
        reconnectTimer: null, syncTimer: null, sendTimer: null, watchdogTimer: null, probeTimer: null, heartbeatTimer: null, plannedTimer: null,
      };
      this.routes.set(route, r);
    }
    return r;
  }

  private setStatus(r: Route<R>, status: WsStatus): void {
    if (r.status === status) return;
    r.status = status;
    for (const fn of this.statusListeners) fn(r.route, status);
  }

  /**
   * Opens the connection on the next tick, so a subscribe → unsubscribe → subscribe sequence in the
   * same tick (React strict mode re-mounting an effect) never opens and kills a socket.
   */
  private connectSoon(r: Route<R>): void {
    this.setStatus(r, "connecting");
    r.reconnectTimer = setTimeout(() => {
      r.reconnectTimer = null;
      this.connect(r);
    }, 0);
  }

  private connect(r: Route<R>): void {
    // A route that is down stays down (red) until a socket actually opens
    if (r.status !== "down") this.setStatus(r, r.connectedBefore || r.attempt > 0 ? "reconnecting" : "connecting");
    r.dataSeen = false;
    let socket: WsSocket;
    try {
      socket = this.opts.createSocket(this.protocol.url(this.opts.baseUrl, r.route));
    } catch (error) {
      this.log.warn("ws: cannot create socket", { route: r.route, error: String(error) });
      this.scheduleReconnect(r, "create-failed");
      return;
    }
    r.socket = socket;
    socket.onopen = () => this.handleOpen(r, socket);
    socket.onmessage = (ev) => this.handleMessage(r, ev.data);
    socket.onclose = () => this.handleLost(r, socket, "closed");
    socket.onerror = () => this.handleLost(r, socket, "error");
  }

  private handleOpen(r: Route<R>, socket: WsSocket): void {
    if (r.socket !== socket) return;
    // A first open that only succeeded after failed attempts also needs the gap repair
    const reconnect = r.connectedBefore || r.failedSinceData;
    r.connectedBefore = true;
    r.onServer = new Set();
    this.setStatus(r, "open");
    this.armLiveness(r);
    this.armHeartbeat(r, socket);
    r.plannedTimer = setTimeout(() => this.reconnectOnPurpose(r, socket), CFG.plannedReconnectH * 3600_000);
    this.sync(r);
    if (reconnect) for (const fn of this.reconnectListeners) fn(r.route);
  }

  private handleMessage(r: Route<R>, data: unknown): void {
    r.lastMessageAt = Date.now();
    this.armLiveness(r);
    let message: unknown;
    try {
      message = typeof data === "string" ? JSON.parse(data) : data;
    } catch (error) {
      this.log.warn("ws: invalid message skipped", { route: r.route, error: String(error) });
      return;
    }
    const reply = this.protocol.reply(message);
    if (reply) {
      const streams = reply.id === undefined ? undefined : r.pending.get(reply.id);
      if (reply.id !== undefined) r.pending.delete(reply.id);
      if (reply.rejected) {
        this.log.warn("ws: command rejected", { route: r.route, reply: message });
        if (streams) this.retrySeparately(r, streams);
      }
      return;
    }
    // Only data proves the connection is healthy; a bare reply can precede an immediate drop
    r.attempt = 0;
    r.failedSinceData = false;
    r.dataSeen = true;
    this.measureLag(r, message); // first, so a listener can ask how old what it gets is
    for (const listener of r.listeners) {
      try {
        listener(message);
      } catch (error) {
        this.log.warn("ws: listener failed", { route: r.route, error: String(error) });
      }
    }
    this.replaceIfLate(r);
  }

  private measureLag(r: Route<R>, message: unknown): void {
    const lagMs = this.opts.lagOf?.(message) ?? null;
    if (lagMs === null) return;
    const now = Date.now();
    // two late messages with a silence between them do not make a lag that lasted
    const silent = now - r.lagAt > CFG.lag.holdSec * 1000;
    r.lagMs = lagMs;
    r.lagAt = now;
    if (lagMs <= CFG.lag.maxSec * 1000) this.clearLate(r);
    else if (r.lateSince === null || silent) r.lateSince = now;
  }

  private clearLate(r: Route<R>): void {
    r.lateSince = null;
    r.lagConfirm = "none";
  }

  /** Replaces a connection whose data has come too late for a while (`ws.lag`). */
  private replaceIfLate(r: Route<R>): void {
    const { socket, lagMs } = r;
    if (r.lateSince === null || !socket) return;
    const now = Date.now();
    if (now - r.lateSince < CFG.lag.holdSec * 1000 || now - r.lagReconnectAt < CFG.lag.retrySec * 1000) return;
    if (this.opts.confirmLag && r.lagConfirm !== "done") {
      if (r.lagConfirm === "none") this.confirmLag(r, socket, this.opts.confirmLag);
      return;
    }
    r.lagReconnectAt = now;
    r.lagReconnects += 1;
    this.log.warn("ws: data comes too late, reconnecting", { route: r.route, lagMs });
    this.detach(r);
    this.connect(r);
  }

  private confirmLag(r: Route<R>, socket: WsSocket, confirm: () => Promise<unknown>): void {
    r.lagConfirm = "running";
    // on a link this slow the answer itself may take long: then the lag is believed
    const timer = setTimeout(() => done(), CFG.lag.confirmSec * 1000);
    const done = () => {
      clearTimeout(timer);
      if (r.socket === socket && r.lagConfirm === "running") r.lagConfirm = "done";
    };
    confirm().then(done, done);
  }

  /** Socket died (close, error or watchdog): schedule a reconnect with backoff. */
  private handleLost(r: Route<R>, socket: WsSocket, reason: string): void {
    if (r.socket !== socket) return;
    this.detach(r);
    this.scheduleReconnect(r, reason);
  }

  private scheduleReconnect(r: Route<R>, reason: string): void {
    if (r.streams.size === 0) return this.goIdle(r);
    if (r.dataSeen) {
      r.drops += 1;
      r.lastDropAt = Date.now();
      r.dataSeen = false;
    }
    r.failedSinceData = true;
    const delay = backoffDelayMs(r.attempt, this.random);
    r.attempt += 1;
    this.log.info("ws: connection lost", { route: r.route, reason, retryInMs: delay });
    this.setStatus(r, r.attempt >= CFG.downAfterAttempts ? "down" : "reconnecting");
    r.reconnectTimer = setTimeout(() => {
      r.reconnectTimer = null;
      this.connect(r);
    }, delay);
  }

  private detach(r: Route<R>): void {
    const socket = r.socket;
    r.socket = null;
    r.onServer = new Set();
    r.pending = new Map();
    r.queue = [];
    r.sentAt = [];
    this.clearLate(r);
    for (const key of ["sendTimer", "watchdogTimer", "probeTimer", "heartbeatTimer", "plannedTimer"] as const) {
      if (r[key]) clearTimeout(r[key]);
      r[key] = null;
    }
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      socket.close();
    }
  }

  private goIdle(r: Route<R>): void {
    this.detach(r);
    if (r.reconnectTimer) clearTimeout(r.reconnectTimer);
    if (r.syncTimer) clearTimeout(r.syncTimer);
    r.reconnectTimer = r.syncTimer = null;
    r.attempt = 0;
    r.connectedBefore = false;
    r.lagMs = null;
    this.setStatus(r, "idle");
  }

  private scheduleSync(r: Route<R>): void {
    if (r.syncTimer) return;
    r.syncTimer = setTimeout(() => {
      r.syncTimer = null;
      this.sync(r);
    }, 0);
  }

  /** Brings the server's subscriptions in line with `r.streams`, in chunked SUBSCRIBE / UNSUBSCRIBE messages. */
  private sync(r: Route<R>): void {
    if (!r.socket || r.status !== "open") return;
    const add = [...r.streams.keys()].filter((s) => !r.onServer.has(s));
    const remove = [...r.onServer].filter((s) => !r.streams.has(s));
    const chunk = this.protocol.subscribeChunk;
    for (const [op, list] of [["subscribe", add], ["unsubscribe", remove]] as const) {
      for (let i = 0; i < list.length; i += chunk) {
        const streams = list.slice(i, i + chunk);
        const id = this.send(r, (id) => this.protocol.command(op, streams, id));
        if (op === "subscribe") r.pending.set(id, streams);
      }
    }
    r.onServer = new Set(r.streams.keys());
  }

  /**
   * A rejected SUBSCRIBE: one bad stream (a symbol delisted since the list was read) can sink the whole chunk,
   * so its streams are sent again one by one. A single stream that is rejected again is given up until the next
   * connection; it no longer counts as subscribed.
   */
  private retrySeparately(r: Route<R>, streams: string[]): void {
    for (const s of streams) r.onServer.delete(s);
    if (streams.length === 1) return;
    for (const s of streams) {
      if (!r.streams.has(s)) continue;
      const id = this.send(r, (id) => this.protocol.command("subscribe", [s], id));
      r.pending.set(id, [s]);
      r.onServer.add(s);
    }
  }

  /** Queues one command; at most `ws.maxMessagesPerSec` leave in any second (Binance drops the connection above that). */
  private send(r: Route<R>, message: (id: number) => string): number {
    const id = r.nextId++;
    r.queue.push(message(id));
    this.drain(r);
    return id;
  }

  private drain(r: Route<R>): void {
    if (r.sendTimer) return;
    while (r.socket && r.status === "open" && r.queue.length > 0) {
      const now = Date.now();
      r.sentAt = r.sentAt.filter((t) => now - t < 1000);
      const gap = this.protocol.commandGapMs ?? 0;
      const lastSent = r.sentAt.at(-1);
      const waitMs = r.sentAt.length >= CFG.maxMessagesPerSec
        ? r.sentAt[0] + 1000 - now
        : lastSent !== undefined && now - lastSent < gap ? lastSent + gap - now : 0;
      if (waitMs > 0) {
        r.sendTimer = setTimeout(() => {
          r.sendTimer = null;
          this.drain(r);
        }, waitMs);
        return;
      }
      r.sentAt.push(now);
      r.socket.send(r.queue.shift()!);
    }
  }

  /** Re-arms the dead-connection watchdog and the idle probe; any incoming message counts as life. */
  private armLiveness(r: Route<R>): void {
    if (r.watchdogTimer) clearTimeout(r.watchdogTimer);
    const socket = r.socket;
    if (!socket) return;
    r.watchdogTimer = setTimeout(() => {
      this.log.warn("ws: watchdog, no message", { route: r.route, afterSec: CFG.watchdogSec });
      this.handleLost(r, socket, "watchdog");
    }, CFG.watchdogSec * 1000);
    this.armProbe(r);
  }

  // Protocol-level ping/pong is answered by the WebSocket implementation itself (browser, `ws`);
  // this application-level probe makes a calm-but-healthy stream produce traffic for the watchdog.
  // It repeats on its own timer: a probe must not postpone the watchdog, only a reply may.
  private armProbe(r: Route<R>): void {
    if (this.protocol.heartbeatSec !== undefined) return; // the fixed heartbeat does the probing
    if (r.probeTimer) clearTimeout(r.probeTimer);
    r.probeTimer = setTimeout(() => {
      this.send(r, (id) => this.protocol.probe(id));
      this.armProbe(r);
    }, CFG.idleProbeSec * 1000);
  }

  /** Protocols that want a ping on a fixed period whatever the traffic (Bybit: every 20 s). */
  private armHeartbeat(r: Route<R>, socket: WsSocket): void {
    const every = this.protocol.heartbeatSec;
    if (every === undefined) return;
    r.heartbeatTimer = setTimeout(() => {
      if (r.socket !== socket) return;
      this.send(r, (id) => this.protocol.probe(id));
      this.armHeartbeat(r, socket);
    }, every * 1000);
  }

  /** Planned reconnect (Binance cuts connections at 24 h): drop and reopen at once, without backoff. */
  private reconnectOnPurpose(r: Route<R>, socket: WsSocket): void {
    if (r.socket !== socket) return;
    this.log.info("ws: planned reconnect", { route: r.route });
    this.detach(r);
    this.connect(r);
  }
}

