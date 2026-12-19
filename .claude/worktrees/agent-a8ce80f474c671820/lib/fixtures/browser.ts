import type { WsSocket } from "@/lib/ws/ws-manager";
import { FixtureSocket } from "./fixture-socket";

/** Browser-side switch of `FIXTURES=1` (mapped to NEXT_PUBLIC_FIXTURES in next.config.ts). */
export const FIXTURES_ENABLED = process.env.NEXT_PUBLIC_FIXTURES === "1";

/** The socket the browser's WsManager opens: a real WebSocket, or the recording's replay in FIXTURES mode. */
export function createBrowserSocket(url: string): WsSocket {
  return FIXTURES_ENABLED && !forcedRealWebSocket() ? new FixtureSocket() : new WebSocket(url);
}

// A seam for e2e tests that script the exchange's socket themselves (page.routeWebSocket): they
// set `window.__REAL_WEBSOCKET__` before the page loads. It has no effect without FIXTURES=1.
function forcedRealWebSocket(): boolean {
  return (window as { __REAL_WEBSOCKET__?: boolean }).__REAL_WEBSOCKET__ === true;
}
