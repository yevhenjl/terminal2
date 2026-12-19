import { DEFAULTS } from "@/config/defaults";
import { consoleLogger, type Logger } from "@/lib/log";

/** Binance USDⓈ-M WebSocket routes (PRD §2): high-frequency book data vs everything else. */
export type WsRoute = "public" | "market";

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
}

/** What `/api/health` reports per route (PRD §15 «Наблюдаемость»). */
export interface WsRouteHealth {
  route: WsRoute;
  status: WsStatus;
  lastMessageAt: number | null;
  streams: number;
}

const CFG = DEFAULTS.ws;

/** Delay before reconnect attempt `attempt` (0-based): 1, 2, 4 … 30 s, each ±20% (PRD §15). */
export function backoffDelayMs(attempt: number, random: () => number = Math.random): number {
  const { initial, factor, max, jitterFrac } = CFG.reconnectBackoffMs;
  const base = Math.min(initial * factor ** attempt, max);
  return Math.round(base * (1 + jitterFrac * (2 * random() - 1)));
}

interface Route {
  route: WsRoute;
  status: WsStatus;
  socket: WsSocket | null;
  /** Number of listeners per stream; the keys are what the server must be subscribed to. */
  streams: Map<string, number>;
  listeners: Set<WsListener>;
  /** Streams the current socket has been told to subscribe to. */
  onServer: Set<string>;
  attempt: number;
  /** Set by a lost connection, cleared by the next data message; makes the next open count as a reconnect. */
  failedSinceData: boolean;
  connectedBefore: boolean;
  lastMessageAt: number | null;
  /** Outgoing messages waiting for a free slot in the per-second budget. */
  queue: string[];
  sentAt: number[];
  nextId: number;
  reconnectTimer: Timer | null;
  syncTimer: Timer | null;
  sendTimer: Timer | null;
  watchdogTimer: Timer | null;
  probeTimer: Timer | null;
  plannedTimer: Timer | null;
}

type Timer = ReturnType<typeof setTimeout>;

/**
 * One manager for browser and server (PRD §15 «Надёжность»): a lazy connection per route,
 * batched SUBSCRIBE / UNSUBSCRIBE, reconnect with backoff and resubscription.
 */
export class WsManager {
  private readonly routes = new Map<WsRoute, Route>();
  private readonly statusListeners = new Set<(route: WsRoute, status: WsStatus) => void>();
  private readonly reconnectListeners = new Set<(route: WsRoute) => void>();
  private readonly log: Logger;
  private readonly random: () => number;

  constructor(private readonly opts: WsManagerOptions) {
    this.log = opts.log ?? consoleLogger;
    this.random = opts.random ?? Math.random;
  }

  /** Listens to every message of `route` and keeps `streams` subscribed until the returned function runs. */
  subscribe(route: WsRoute, streams: string[], listener: WsListener): () => void {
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

  onStatus(fn: (route: WsRoute, status: WsStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  /** Fires after a lost connection came back and its subscriptions were re-sent. */
  onReconnected(fn: (route: WsRoute) => void): () => void {
    this.reconnectListeners.add(fn);
    return () => this.reconnectListeners.delete(fn);
  }

  getStatus(route: WsRoute): WsStatus {
    return this.routes.get(route)?.status ?? "idle";
  }

  health(): WsRouteHealth[] {
    return [...this.routes.values()].map((r) => ({
      route: r.route, status: r.status, lastMessageAt: r.lastMessageAt, streams: r.streams.size,
    }));
  }

  /** Closes every connection and stops all timers. */
  close(): void {
    for (const r of this.routes.values()) {
      r.streams.clear();
      r.listeners.clear();
      this.goIdle(r);
    }
  }

  private route(route: WsRoute): Route {
    let r = this.routes.get(route);
    if (!r) {
      r = {
        route, status: "idle", socket: null, streams: new Map(), listeners: new Set(), onServer: new Set(),
        attempt: 0, failedSinceData: false, connectedBefore: false, lastMessageAt: null, queue: [], sentAt: [], nextId: 1,
        reconnectTimer: null, syncTimer: null, sendTimer: null, watchdogTimer: null, probeTimer: null, plannedTimer: null,
      };
      this.routes.set(route, r);
    }
    return r;
  }

  private setStatus(r: Route, status: WsStatus): void {
    if (r.status === status) return;
    r.status = status;
    for (const fn of this.statusListeners) fn(r.route, status);
  }

  /**
   * Opens the connection on the next tick, so a subscribe → unsubscribe → subscribe sequence in the
   * same tick (React strict mode re-mounting an effect) never opens and kills a socket.
   */
  private connectSoon(r: Route): void {
    this.setStatus(r, "connecting");
    r.reconnectTimer = setTimeout(() => {
      r.reconnectTimer = null;
      this.connect(r);
    }, 0);
  }

  private connect(r: Route): void {
    // A route that is down stays down (red) until a socket actually opens
    if (r.status !== "down") this.setStatus(r, r.connectedBefore || r.attempt > 0 ? "reconnecting" : "connecting");
    let socket: WsSocket;
    try {
      socket = this.opts.createSocket(`${this.opts.baseUrl.replace(/\/$/, "")}/${r.route}/ws`);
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

  private handleOpen(r: Route, socket: WsSocket): void {
    if (r.socket !== socket) return;
    // A first open that only succeeded after failed attempts also needs the gap repair
    const reconnect = r.connectedBefore || r.failedSinceData;
    r.connectedBefore = true;
    r.onServer = new Set();
    this.setStatus(r, "open");
    this.armLiveness(r);
    r.plannedTimer = setTimeout(() => this.reconnectOnPurpose(r, socket), CFG.plannedReconnectH * 3600_000);
    this.sync(r);
    if (reconnect) for (const fn of this.reconnectListeners) fn(r.route);
  }

  private handleMessage(r: Route, data: unknown): void {
    r.lastMessageAt = Date.now();
    this.armLiveness(r);
    let message: unknown;
    try {
      message = typeof data === "string" ? JSON.parse(data) : data;
    } catch (error) {
      this.log.warn("ws: invalid message skipped", { route: r.route, error: String(error) });
      return;
    }
    if (isCommandReply(message)) {
      if ("error" in message) this.log.warn("ws: command rejected", { route: r.route, reply: message });
      return;
    }
    // Only data proves the connection is healthy; a bare reply can precede an immediate drop
    r.attempt = 0;
    r.failedSinceData = false;
    for (const listener of r.listeners) {
      try {
        listener(message);
      } catch (error) {
        this.log.warn("ws: listener failed", { route: r.route, error: String(error) });
      }
    }
  }

  /** Socket died (close, error or watchdog): schedule a reconnect with backoff. */
  private handleLost(r: Route, socket: WsSocket, reason: string): void {
    if (r.socket !== socket) return;
    this.detach(r);
    this.scheduleReconnect(r, reason);
  }

  private scheduleReconnect(r: Route, reason: string): void {
    if (r.streams.size === 0) return this.goIdle(r);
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

  private detach(r: Route): void {
    const socket = r.socket;
    r.socket = null;
    r.onServer = new Set();
    r.queue = [];
    r.sentAt = [];
    for (const key of ["sendTimer", "watchdogTimer", "probeTimer", "plannedTimer"] as const) {
      if (r[key]) clearTimeout(r[key]);
      r[key] = null;
    }
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      socket.close();
    }
  }

  private goIdle(r: Route): void {
    this.detach(r);
    if (r.reconnectTimer) clearTimeout(r.reconnectTimer);
    if (r.syncTimer) clearTimeout(r.syncTimer);
    r.reconnectTimer = r.syncTimer = null;
    r.attempt = 0;
    r.connectedBefore = false;
    this.setStatus(r, "idle");
  }

  private scheduleSync(r: Route): void {
    if (r.syncTimer) return;
    r.syncTimer = setTimeout(() => {
      r.syncTimer = null;
      this.sync(r);
    }, 0);
  }

  /** Brings the server's subscriptions in line with `r.streams`, in chunked SUBSCRIBE / UNSUBSCRIBE messages. */
  private sync(r: Route): void {
    if (!r.socket || r.status !== "open") return;
    const add = [...r.streams.keys()].filter((s) => !r.onServer.has(s));
    const remove = [...r.onServer].filter((s) => !r.streams.has(s));
    for (const [method, list] of [["SUBSCRIBE", add], ["UNSUBSCRIBE", remove]] as const) {
      for (let i = 0; i < list.length; i += CFG.subscribeChunk) {
        const params = list.slice(i, i + CFG.subscribeChunk);
        this.send(r, method, params);
      }
    }
    r.onServer = new Set(r.streams.keys());
  }

  /** Queues one command; at most `ws.maxMessagesPerSec` leave in any second (Binance drops the connection above that). */
  private send(r: Route, method: string, params?: string[]): void {
    r.queue.push(JSON.stringify({ method, ...(params && { params }), id: r.nextId++ }));
    this.drain(r);
  }

  private drain(r: Route): void {
    if (r.sendTimer) return;
    while (r.socket && r.status === "open" && r.queue.length > 0) {
      const now = Date.now();
      r.sentAt = r.sentAt.filter((t) => now - t < 1000);
      if (r.sentAt.length >= CFG.maxMessagesPerSec) {
        r.sendTimer = setTimeout(() => {
          r.sendTimer = null;
          this.drain(r);
        }, r.sentAt[0] + 1000 - now);
        return;
      }
      r.sentAt.push(now);
      r.socket.send(r.queue.shift()!);
    }
  }

  /** Re-arms the dead-connection watchdog and the idle probe; any incoming message counts as life. */
  private armLiveness(r: Route): void {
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
  private armProbe(r: Route): void {
    if (r.probeTimer) clearTimeout(r.probeTimer);
    r.probeTimer = setTimeout(() => {
      this.send(r, "LIST_SUBSCRIPTIONS");
      this.armProbe(r);
    }, CFG.idleProbeSec * 1000);
  }

  /** Planned reconnect (Binance cuts connections at 24 h): drop and reopen at once, without backoff. */
  private reconnectOnPurpose(r: Route, socket: WsSocket): void {
    if (r.socket !== socket) return;
    this.log.info("ws: planned reconnect", { route: r.route });
    this.detach(r);
    this.connect(r);
  }
}

/** `{ result, id }` or `{ error, id }`: the answer to one of our SUBSCRIBE / UNSUBSCRIBE / LIST commands. */
function isCommandReply(message: unknown): message is Record<string, unknown> {
  return typeof message === "object" && message !== null && "id" in message && ("result" in message || "error" in message);
}
