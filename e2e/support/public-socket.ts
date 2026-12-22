import type { Page } from "@playwright/test";

/**
 * The page's own /public socket (`<symbol>@bookTicker`, for the Hint H19): commands are answered and no quote ever comes.
 * Needed wherever a test forces real WebSockets, or that one would leave for the network.
 */
export async function mockPublicSocket(page: Page): Promise<void> {
  await page.routeWebSocket(/fstream\.binance\.com\/public\/ws$/, (ws) => {
    ws.onMessage((raw) => ws.send(JSON.stringify({ result: null, id: (JSON.parse(String(raw)) as { id: number }).id })));
  });
}
