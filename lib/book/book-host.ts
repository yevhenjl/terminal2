import { BYBIT_PROTOCOL } from "@/lib/exchange/bybit/ws-protocol";
import { parseBybitSnapshot } from "@/lib/exchange/bybit/orderbook";
import { parseBinanceSnapshot } from "@/lib/exchange/binance/depth";
import { BybitFixtureSocket, BinanceFixtureSocket } from "@/lib/fixtures/bybit-fixture-socket";
import { BINANCE_PROTOCOL, WsManager, type WsProtocol, type WsSocket } from "@/lib/ws/ws-manager";
import { BinanceBookEngine } from "./binance-engine";
import { BybitBookEngine, type BookStatus, type BookView, type BybitSymbolAnswer } from "./book-engine";
import type { HeatmapFrame } from "./heatmap";
import { DEFAULTS } from "@/config/defaults";
import { OrderBook, type BookFrame, type BookOptions } from "./order-book";
import type { BookSource } from "@/lib/types";

/** Messages to the book worker. */
export type BookRequest =
  | { type: "init"; bybitWsBase: string; binanceWsBase: string; fixtures: boolean; speed: number; origin: string }
  | { type: "open"; symbol: string; options: BookOptions }
  | { type: "configure"; options: BookOptions }
  | { type: "rebuild" }
  | { type: "close" }
  | { type: "frame"; id: number; view: BookView }
  | { type: "heatmap"; id: number; request: HeatmapRequest }
  | { type: "tickSize"; symbol: string; tickSize: string };

/** The heatmap's candles from `fromT` on (ms, exchange clock) for a chart of `tfMs`; `offsetMs` = exchange − browser clock. */
export interface HeatmapRequest {
  tfMs: number;
  offsetMs: number;
  fromT: number;
  tickSize: string;
}

/** Messages from the book worker. */
export type BookReply =
  | { type: "frame"; id: number; frame: BookFrame }
  | { type: "heatmap"; id: number; frame: HeatmapFrame }
  | { type: "status"; symbol: string; status: BookStatus; source: BookSource };

/**
 * Binance's combined-stream endpoint on /public (PRD §2): SUBSCRIBE works on it as on `/public/ws`, and every message
 * comes as `{ stream, data }`, which is how the depth and the RPI depth events (both `depthUpdate`) are told apart.
 */
const BINANCE_BOOK_PROTOCOL: WsProtocol = { ...BINANCE_PROTOCOL, url: (baseUrl) => `${baseUrl.replace(/\/$/, "")}/public/stream` };

async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(url, { signal, cache: "no-store" });
  if (!res.ok) throw new Error(`${new URL(url).pathname} answered ${res.status}`);
  return res.json();
}

/**
 * The book side of the worker (PRD §6 «Агрегацию лучше считать в Web Worker»): owns the Bybit and Binance sockets,
 * the REST snapshots and the books, and answers `frame` requests with the bins of a view. The same object runs on
 * the page when no Worker can be made.
 */
export function createBookHost(post: (reply: BookReply) => void): (request: BookRequest) => void {
  let book: OrderBook | null = null;
  let sockets: WsManager<string>[] = [];
  let currentSymbol = "";
  let lastStatus = "";
  // a heatmap column a second (PRD §6) while a symbol is open, whatever the page draws
  let sampler: ReturnType<typeof setInterval> | null = null;
  const stopSampler = () => {
    if (sampler) clearInterval(sampler);
    sampler = null;
  };
  // posts the status and the source of the shown book when either changed
  const report = () => {
    if (!book) return;
    const status = book.status();
    const source = book.effectiveSource();
    if (`${status}|${source}` === lastStatus) return;
    lastStatus = `${status}|${source}`;
    post({ type: "status", symbol: currentSymbol, status, source });
  };
  return (request) => {
    if (request.type === "init") {
      const { bybitWsBase, binanceWsBase, fixtures, speed, origin } = request;
      for (const ws of sockets) ws.close();
      book?.close();
      stopSampler();
      const bybitWs = new WsManager<string>({
        baseUrl: bybitWsBase, protocol: BYBIT_PROTOCOL,
        createSocket: (url): WsSocket => (fixtures ? new BybitFixtureSocket(speed) : new WebSocket(url)),
      });
      const binanceWs = new WsManager<string>({
        baseUrl: binanceWsBase, protocol: BINANCE_BOOK_PROTOCOL,
        createSocket: (url): WsSocket => (fixtures ? new BinanceFixtureSocket(speed) : new WebSocket(url)),
      });
      sockets = [bybitWs, binanceWs];
      const onChange = () => report();
      const bybit = new BybitBookEngine({
        ws: bybitWs,
        fetchSymbol: async (symbol, signal) =>
          (await getJson(`${origin}/api/bybit-symbol?symbol=${encodeURIComponent(symbol)}`, signal)) as BybitSymbolAnswer,
        fetchSnapshot: async (bybitSymbol, signal) =>
          parseBybitSnapshot(await getJson(`${origin}/api/depth?exchange=bybit&symbol=${encodeURIComponent(bybitSymbol)}`, signal)),
        onChange,
      });
      const binance = new BinanceBookEngine({
        ws: binanceWs,
        fetchSnapshot: async (symbol, kind, signal) =>
          parseBinanceSnapshot(await getJson(`${origin}/api/depth?exchange=binance&symbol=${encodeURIComponent(symbol)}&kind=${kind}`, signal)),
        onChange,
      });
      book = new OrderBook(bybit, binance);
      return;
    }
    if (!book) return;
    switch (request.type) {
      case "open":
        currentSymbol = request.symbol;
        lastStatus = "";
        book.open(request.symbol, request.options);
        report();
        if (!sampler) {
          const b = book;
          sampler = setInterval(() => b.sampleHeatmap(Date.now()), DEFAULTS.book.heatmap.sampleMs);
        }
        return;
      case "configure":
        lastStatus = "";
        book.configure(request.options);
        report();
        return;
      case "rebuild":
        book.rebuild();
        return;
      case "close":
        currentSymbol = "";
        stopSampler();
        book.close();
        return;
      case "frame":
        post({ type: "frame", id: request.id, frame: book.frame(request.view) });
        return;
      case "tickSize":
        if (request.symbol === currentSymbol) book.setTickSize(request.tickSize);
        return;
      case "heatmap":
        post({ type: "heatmap", id: request.id, frame: book.heatmap(request.request) });
    }
  };
}
