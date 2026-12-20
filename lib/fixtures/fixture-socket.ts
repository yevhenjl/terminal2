import type { WsSocket } from "@/lib/ws/ws-manager";
import { resolveSpeed } from "./player";

export function fixtureStreamUrl(stream: string, speed: number): string {
  return `/api/fixtures/stream?${new URLSearchParams({ stream, speed: String(speed) })}`;
}

/** Replay speed for this page: `?fixtures_speed=N` in the page URL, else `NEXT_PUBLIC_FIXTURES_SPEED`, else ×1. */
export function pageReplaySpeed(): number {
  const fromUrl = new URLSearchParams(window.location.search).get("fixtures_speed");
  return resolveSpeed(fromUrl, process.env.NEXT_PUBLIC_FIXTURES_SPEED);
}

/** Starts replaying one recorded stream; `onMessage` gets each raw message as JSON text. */
export type StreamOpener = (
  stream: string, speed: number, handlers: { onMessage: (data: string) => void; onError: () => void },
) => { close: () => void };

/** Asks the server whether `stream` is in the recording (`check=1`). */
async function recordedStream(stream: string): Promise<boolean> {
  const res = await fetch(`/api/fixtures/stream?${new URLSearchParams({ stream, check: "1" })}`);
  return ((await res.json()) as { recorded?: boolean }).recorded !== false;
}

/**
 * The browser's opener: the server's replay of the stream over server-sent events. With `probe`, a stream that is not in
 * the recording opens nothing: it would only stay silent, and each open EventSource holds one of the browser's six
 * HTTP/1.1 connections to the dev server, which the REST requests of the page then wait for.
 */
function eventSourceOpener(Source: typeof EventSource, probe?: (stream: string) => Promise<boolean>): StreamOpener {
  return (stream, speed, { onMessage, onError }) => {
    let source: EventSource | null = null;
    let closed = false;
    const open = () => {
      if (closed) return;
      source = new Source(fixtureStreamUrl(stream, speed));
      source.onmessage = (ev) => onMessage(String(ev.data));
      source.onerror = onError;
    };
    if (probe) probe(stream).then((recorded) => recorded && open(), open);
    else open();
    return { close: () => { closed = true; source?.close(); } };
  };
}

interface Command { method: string; params?: string[]; id: number }

/**
 * Stands in for a WebSocket when `FIXTURES=1`. It speaks the slice of the Binance
 * protocol `WsManager` uses (SUBSCRIBE, UNSUBSCRIBE, LIST_SUBSCRIPTIONS, each answered with
 * `{ result, id }`) and feeds every subscribed stream from the server's replay of the recording
 * (`/api/fixtures/stream`) instead of from Binance. The server's own sockets pass an `openStream`
 * that plays the recording in process.
 */
export class FixtureSocket implements WsSocket {
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  private readonly sources = new Map<string, { close: () => void }>();
  private readonly openStream: StreamOpener;
  private readonly speed: number;
  private closed = false;

  constructor(opts: { speed?: number; EventSource?: typeof EventSource; openStream?: StreamOpener } = {}) {
    this.speed = opts.speed ?? pageReplaySpeed();
    this.openStream = opts.openStream
      ?? (opts.EventSource ? eventSourceOpener(opts.EventSource) : eventSourceOpener(EventSource, recordedStream));
    // A real socket opens asynchronously: the manager assigns its handlers right after creating it
    setTimeout(() => !this.closed && this.onopen?.(new Event("open")), 0);
  }

  send(data: string): void {
    const command = JSON.parse(data) as Command;
    switch (command.method) {
      case "SUBSCRIBE":
        this.reply(command.id, null); // the ack comes before the first data message, as on Binance
        for (const stream of command.params ?? []) this.startStream(stream);
        return;
      case "UNSUBSCRIBE":
        for (const stream of command.params ?? []) this.stopStream(stream);
        return this.reply(command.id, null);
      case "LIST_SUBSCRIPTIONS":
        return this.reply(command.id, [...this.sources.keys()]);
      default:
        return this.reply(command.id, null);
    }
  }

  close(): void {
    this.closed = true;
    for (const stream of [...this.sources.keys()]) this.stopStream(stream);
  }

  private startStream(stream: string): void {
    if (this.sources.has(stream)) return;
    const source = this.openStream(stream, this.speed, {
      onMessage: (data) => this.onmessage?.(new MessageEvent("message", { data })),
      // EventSource would silently reconnect and restart the replay: surface the failure instead
      onError: () => {
        this.stopStream(stream);
        this.onerror?.(new Event("error"));
      },
    });
    this.sources.set(stream, source);
  }

  private stopStream(stream: string): void {
    this.sources.get(stream)?.close();
    this.sources.delete(stream);
  }

  private reply(id: number, result: unknown): void {
    // Asynchronous, like a server answer; the manager treats any message as proof of life
    setTimeout(() => !this.closed && this.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ result, id }) })), 0);
  }
}
