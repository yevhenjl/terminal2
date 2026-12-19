import type { WsSocket } from "../ws-manager";

/** One client connection as the fake server sees it. */
export interface FakeConnection {
  url: string;
  route: string;
  subscriptions: Set<string>;
  open: boolean;
  /** Time (ms) of every message the client sent, for rate-limit assertions. */
  sentAt: number[];
  /** Every message the client sent, parsed. */
  sent: { method: string; params?: string[]; id?: number }[];
}

class FakeClientSocket implements WsSocket {
  onopen: WsSocket["onopen"] = null;
  onmessage: WsSocket["onmessage"] = null;
  onclose: WsSocket["onclose"] = null;
  onerror: WsSocket["onerror"] = null;
  constructor(private readonly server: FakeWsServer, readonly conn: FakeConnection) {}
  send(data: string): void { this.server.receive(this, data); }
  close(): void { this.server.disconnect(this); }
}

/**
 * In-memory stand-in for a Binance WebSocket endpoint (the seam of the manager tests): speaks
 * SUBSCRIBE / UNSUBSCRIBE / LIST_SUBSCRIPTIONS, can be told to drop every connection, refuse new
 * ones (network off) or go silent (alive socket that never answers).
 */
export class FakeWsServer {
  readonly connections: FakeConnection[] = [];
  refusing = false;
  silent = false;
  private readonly sockets = new Map<FakeConnection, FakeClientSocket>();

  /** Pass as the manager's `createSocket`. */
  createSocket = (url: string): WsSocket => {
    const conn: FakeConnection = {
      url, route: new URL(url).pathname.split("/")[1], subscriptions: new Set(), open: false, sentAt: [], sent: [],
    };
    const socket = new FakeClientSocket(this, conn);
    this.connections.push(conn);
    this.sockets.set(conn, socket);
    setTimeout(() => {
      if (!this.sockets.has(conn)) return;
      if (this.refusing) {
        socket.onerror?.(new Event("error"));
        this.finish(socket);
        return;
      }
      conn.open = true;
      socket.onopen?.(new Event("open"));
    }, 0);
    return socket;
  };

  /** Connections that are currently open. */
  get live(): FakeConnection[] { return this.connections.filter((c) => c.open); }

  subscriptionsOf(route: string): string[] {
    return [...new Set(this.live.filter((c) => c.route === route).flatMap((c) => [...c.subscriptions]))].sort();
  }

  /** Server-side forced disconnect of every open connection. */
  dropAll(): void {
    for (const socket of [...this.sockets.values()]) this.finish(socket);
  }

  /** Sends a payload to every open connection of a route. */
  push(route: string, payload: unknown): void {
    const data = typeof payload === "string" ? payload : JSON.stringify(payload);
    for (const [conn, socket] of this.sockets) {
      if (conn.open && conn.route === route) socket.onmessage?.(new MessageEvent("message", { data }));
    }
  }

  receive(socket: FakeClientSocket, data: string): void {
    const { conn } = socket;
    if (!conn.open) return;
    conn.sentAt.push(Date.now());
    const message = JSON.parse(data) as FakeConnection["sent"][number];
    conn.sent.push(message);
    if (message.method === "SUBSCRIBE") for (const s of message.params ?? []) conn.subscriptions.add(s);
    if (message.method === "UNSUBSCRIBE") for (const s of message.params ?? []) conn.subscriptions.delete(s);
    if (this.silent) return;
    const result = message.method === "LIST_SUBSCRIPTIONS" ? [...conn.subscriptions] : null;
    setTimeout(() => {
      if (conn.open) socket.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ result, id: message.id }) }));
    }, 0);
  }

  /** Client-initiated close. */
  disconnect(socket: FakeClientSocket): void {
    socket.conn.open = false;
    this.sockets.delete(socket.conn);
  }

  private finish(socket: FakeClientSocket): void {
    const wasKnown = this.sockets.has(socket.conn);
    socket.conn.open = false;
    this.sockets.delete(socket.conn);
    if (wasKnown) socket.onclose?.(new CloseEvent("close"));
  }
}
