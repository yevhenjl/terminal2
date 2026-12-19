import { createBrowserSocket } from "@/lib/fixtures/browser";
import { BINANCE_WS } from "@/lib/exchange/binance/ws-endpoint";
import { WsManager } from "./ws-manager";

let manager: WsManager | null = null;

/** The browser's one `WsManager`, shared by every chart (PRD §15: one manager for browser and server). */
export function browserWsManager(): WsManager {
  manager ??= new WsManager({ baseUrl: BINANCE_WS, createSocket: createBrowserSocket });
  return manager;
}
