import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { makeCandles } from "./backend";

/** One unmasked text frame (RFC 6455); every message here is under 64 KiB. */
function frame(text: string): Buffer {
  const body = Buffer.from(text);
  if (body.length < 126) return Buffer.concat([Buffer.from([0x81, body.length]), body]);
  const head = Buffer.from([0x81, 126, 0, 0]);
  head.writeUInt16BE(body.length, 2);
  return Buffer.concat([head, body]);
}

/** The whole masked text frames at the start of `data`; `size` is how much of it they took. */
function readFrames(data: Buffer): { texts: string[]; size: number } {
  const texts: string[] = [];
  let at = 0;
  while (data.length >= at + 6) {
    const short = data[at + 1] & 0x7f;
    const head = short === 126 ? 4 : 2;
    const length = short === 126 ? data.readUInt16BE(at + 2) : short;
    const end = at + head + 4 + length;
    if (data.length < end) break;
    const mask = data.subarray(at + head, at + head + 4);
    if ((data[at] & 0x0f) === 1) texts.push(data.subarray(at + head + 4, end).map((b, i) => b ^ mask[i % 4]).toString());
    at = end;
  }
  return { texts, size: at };
}

/**
 * A real WebSocket server in the place of Binance's /market route: it answers the commands and sends a kline event of
 * BTCUSDT 5m four times a second. `context.setOffline` cuts only real sockets of the browser: a `routeWebSocket` one, and
 * the fixtures' event streams that are already open, go on delivering. Call it after `mockBackend`.
 */
export async function serveMarketSocket(page: Page): Promise<{ close: () => void }> {
  const server = createServer();
  server.on("upgrade", (request, socket) => {
    const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let received: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      const { texts, size } = readFrames(received);
      received = received.subarray(size);
      for (const text of texts) socket.write(frame(JSON.stringify({ result: null, id: (JSON.parse(text) as { id: number }).id })));
    });
    const timer = setInterval(() => {
      const k = makeCandles("5m", 1)[0];
      socket.write(frame(JSON.stringify({
        e: "kline", E: Date.now(), s: "BTCUSDT",
        k: { t: k.t, i: "5m", x: false, n: k.trades, o: `${k.o}`, h: `${k.h}`, l: `${k.l}`, c: `${k.c}`, v: `${k.v}`, q: `${k.qv}`, Q: `${k.takerBuyQv}` },
      })));
    }, 250);
    socket.on("close", () => clearInterval(timer));
    socket.on("error", () => clearInterval(timer));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await page.addInitScript((url) => {
    const Page = window.WebSocket;
    window.WebSocket = class extends Page {
      constructor(to: string | URL, protocols?: string | string[]) {
        super(/fstream\.binance\.com\/market\//.test(String(to)) ? url : to, protocols);
      }
    };
  }, `ws://127.0.0.1:${port}/`);
  return { close: () => { server.closeAllConnections(); server.close(); } };
}
