import { BYBIT_PROTOCOL } from "@/lib/exchange/bybit/ws-protocol";
import { parseBybitSnapshot } from "@/lib/exchange/bybit/orderbook";
import { BybitFixtureSocket } from "@/lib/fixtures/bybit-fixture-socket";
import { WsManager, type WsSocket } from "@/lib/ws/ws-manager";
import { BybitBookEngine, type BookFrame, type BookStatus, type BookView, type BybitSymbolAnswer } from "./book-engine";

/** Messages to the book worker. */
export type BookRequest =
  | { type: "init"; wsBase: string; fixtures: boolean; speed: number; origin: string }
  | { type: "open"; symbol: string }
  | { type: "close" }
  | { type: "frame"; id: number; view: BookView };

/** Messages from the book worker. */
export type BookReply =
  | { type: "frame"; id: number; frame: BookFrame }
  | { type: "status"; symbol: string; status: BookStatus };

/**
 * The book side of the worker (PRD §6 «Агрегацию лучше считать в Web Worker»): owns the Bybit socket, the REST
 * snapshots and the book, and answers `frame` requests with the bins of a view. The same object runs on the page
 * when no Worker can be made.
 */
export function createBookHost(post: (reply: BookReply) => void): (request: BookRequest) => void {
  let engine: BybitBookEngine | null = null;
  let ws: WsManager<string> | null = null;
  let currentSymbol = "";
  return (request) => {
    if (request.type === "init") {
      const { wsBase, fixtures, speed, origin } = request;
      ws?.close();
      ws = new WsManager<string>({
        baseUrl: wsBase, protocol: BYBIT_PROTOCOL,
        createSocket: (url): WsSocket => (fixtures ? new BybitFixtureSocket(speed) : new WebSocket(url)),
      });
      engine?.close();
      const manager = ws;
      engine = new BybitBookEngine({
        ws: manager,
        fetchSymbol: async (symbol, signal) => {
          const res = await fetch(`${origin}/api/bybit-symbol?symbol=${encodeURIComponent(symbol)}`, { signal, cache: "no-store" });
          if (!res.ok) throw new Error(`/api/bybit-symbol answered ${res.status}`);
          return (await res.json()) as BybitSymbolAnswer;
        },
        fetchSnapshot: async (bybitSymbol, signal) => {
          const res = await fetch(`${origin}/api/depth?exchange=bybit&symbol=${encodeURIComponent(bybitSymbol)}`, { signal, cache: "no-store" });
          if (!res.ok) throw new Error(`/api/depth answered ${res.status}`);
          return parseBybitSnapshot(await res.json());
        },
        onChange: () => {
          if (engine) post({ type: "status", symbol: currentSymbol, status: engine.status() });
        },
      });
      return;
    }
    if (!engine) return;
    if (request.type === "open") {
      currentSymbol = request.symbol;
      engine.open(request.symbol);
    } else if (request.type === "close") {
      currentSymbol = "";
      engine.close();
    } else {
      post({ type: "frame", id: request.id, frame: engine.frame(request.view) });
    }
  };
}
