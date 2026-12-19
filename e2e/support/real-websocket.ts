import type { Page } from "@playwright/test";

/**
 * The dev server runs with FIXTURES=1, so the page replays the recording unless told otherwise.
 * Tests that script the exchange's socket themselves (`page.routeWebSocket`) call this first, so
 * the page opens a real WebSocket, which their route then intercepts: still no network.
 */
export async function forceRealWebSocket(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as { __REAL_WEBSOCKET__?: boolean }).__REAL_WEBSOCKET__ = true;
  });
}
