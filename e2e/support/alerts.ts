import type { Page } from "@playwright/test";
import type { PriceAlert } from "../../lib/types";

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

interface Patch { id: string; fired?: { after: number; side: string; price: number }; price?: number }

/** An in-memory stand-in for `/api/alerts`, and a `/api/stream` whose snapshot carries the alerts. `createDelayMs`: a slow answer to a new alert. */
export async function mockAlerts(page: Page, alerts: PriceAlert[] = [], firings: unknown[] = [], createDelayMs = 0) {
  const patches: Patch[] = [];
  let n = 0;
  await page.route("**/api/alerts*", async (route) => {
    const request = route.request();
    if (request.method() === "DELETE") {
      const id = new URL(request.url()).searchParams.get("id");
      alerts.splice(alerts.findIndex((a) => a.id === id), 1);
      return route.fulfill({ status: 204 });
    }
    const body = request.postDataJSON();
    if (request.method() === "POST") {
      await new Promise((resolve) => setTimeout(resolve, createDelayMs));
      const alert: PriceAlert = { ...body, id: `a${++n}`, createdTs: Date.now(), active: true };
      alerts.push(alert);
      return route.fulfill({ status: 201, json: { alert } });
    }
    patches.push(body);
    const alert = alerts.find((a) => a.id === body.id)!;
    if (body.fired) Object.assign(alert, { active: alert.repeat, firedTs: Date.now() });
    else Object.assign(alert, body);
    return route.fulfill({ json: { alert } });
  });
  const tickers = ["BTCUSDT", "ETHUSDT"].map((symbol) => ({ symbol, last: 100, change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 }));
  await page.route("**/api/stream", (route) => route.fulfill({
    status: 200, contentType: "text/event-stream",
    body: `retry: 600000\n${sse("snapshot", { ts: Date.now(), tickers, alerts: alerts.filter((a) => a.active), firings })}`,
  }));
  return { alerts, patches };
}

/** The alerts drawn on the chart, `price:kind:tick|tf[:repeat]` each. */
export const drawnAlerts = async (page: Page) => ((await page.getByTestId("candle-chart").getAttribute("data-alerts")) ?? "").split(" ").filter(Boolean);
