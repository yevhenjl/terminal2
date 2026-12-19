import type { WsSocket } from "@/lib/ws/ws-manager";

interface Command { op?: string; args?: string[]; req_id?: string; method?: string; params?: string[]; id?: number }

/** Loads every recorded message of a stream with its offset (ms from the start of the recording). */
export type EntriesLoader = (stream: string) => Promise<{ t: number; data: unknown }[]>;

const loadEntries: EntriesLoader = async (stream) => {
  const res = await fetch(`/api/fixtures/stream?${new URLSearchParams({ stream, format: "json" })}`);
  if (!res.ok) throw new Error(`fixture stream ${stream} answered ${res.status}`);
  return ((await res.json()) as { entries: { t: number; data: unknown }[] }).entries;
};

/**
 * Stands in for a Bybit V5 public socket when `FIXTURES=1` (ticket 20): it answers the `subscribe`, `unsubscribe`
 * and `ping` commands of `BYBIT_PROTOCOL` with `{ success, op, req_id }` and replays each subscribed topic from the
 * recording at the page's speed. Unlike `FixtureSocket` it loads a topic's messages in one request and paces them
 * itself, so it holds no HTTP connection open (see `/api/fixtures/stream` `format=json`).
 */
export class BybitFixtureSocket implements WsSocket {
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>[]>();
  protected closed = false;

  constructor(private readonly speed: number, private readonly load: EntriesLoader = loadEntries) {
    setTimeout(() => !this.closed && this.onopen?.(new Event("open")), 0);
  }

  send(data: string): void {
    const command = JSON.parse(data) as Command;
    // the ack comes before the first data message, as on Bybit
    const reply = { success: true, op: command.op, req_id: command.req_id, ...(command.op === "ping" && { ret_msg: "pong" }) };
    setTimeout(() => !this.closed && this.emit(reply), 0);
    if (command.op === "subscribe") for (const topic of command.args ?? []) void this.start(topic);
    if (command.op === "unsubscribe") for (const topic of command.args ?? []) this.stop(topic);
  }

  /** What one recorded message of `topic` looks like on the wire. */
  protected wrap(_topic: string, data: unknown): unknown {
    return data;
  }

  close(): void {
    this.closed = true;
    for (const topic of [...this.timers.keys()]) this.stop(topic);
  }

  protected emit(message: unknown): void {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
  }

  protected async start(topic: string): Promise<void> {
    if (this.timers.has(topic)) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    this.timers.set(topic, timers);
    let entries: { t: number; data: unknown }[];
    try {
      entries = await this.load(topic);
    } catch {
      this.stop(topic);
      if (!this.closed) this.onerror?.(new Event("error"));
      return;
    }
    if (this.timers.get(topic) !== timers) return;
    const t0 = entries[0]?.t ?? 0;
    for (const entry of entries) {
      timers.push(setTimeout(() => !this.closed && this.emit(this.wrap(topic, entry.data)), (entry.t - t0) / this.speed));
    }
  }

  protected stop(topic: string): void {
    for (const timer of this.timers.get(topic) ?? []) clearTimeout(timer);
    this.timers.delete(topic);
  }
}

/**
 * The same replay for the Binance book socket (ticket 21): Binance's combined-stream protocol, `SUBSCRIBE` /
 * `UNSUBSCRIBE` / `LIST_SUBSCRIPTIONS` answered with `{ result, id }`, every message wrapped as `{ stream, data }`.
 */
export class BinanceFixtureSocket extends BybitFixtureSocket {
  override send(data: string): void {
    const command = JSON.parse(data) as Command;
    const result = command.method === "LIST_SUBSCRIPTIONS" ? [] : null;
    setTimeout(() => !this.closed && this.emit({ result, id: command.id }), 0);
    if (command.method === "SUBSCRIBE") for (const stream of command.params ?? []) void this.start(stream);
    if (command.method === "UNSUBSCRIBE") for (const stream of command.params ?? []) this.stop(stream);
  }

  protected override wrap(stream: string, data: unknown): unknown {
    return { stream, data };
  }
}
