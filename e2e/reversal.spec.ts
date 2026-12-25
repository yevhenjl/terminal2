import { expect, test, type Page } from "@playwright/test";
import { costShare } from "../lib/reversal/plan";
import { drawnAlerts, mockAlerts } from "./support/alerts";
import { mockPumpFade, PUMP } from "./support/pump-fade";

// Ticket 38, PRD §10.7 «Отображение на основном графике»: the verdict, the plan and its lines on the pump-and-fade fixture.
// The rows are what the server's state machine says about it (its own acceptance: lib/server/reversal-latency.test.ts).

const chart = (page: Page) => page.getByTestId("candle-chart");
const badge = (page: Page) => page.getByTestId("reversal-badge");
const PLAN = "short 104.8 106.17 103.68 102.95 102.23";

/** «entry sl tp1 tp2 tp3» as drawn. */
const drawn = async (page: Page) => ((await chart(page).getAttribute("data-plan")) ?? "").split(" ").slice(1, 6).map(Number);

/** Height of a price in the page, from the prices «Алерт здесь» names at two heights. */
async function priceToY(page: Page): Promise<(price: number) => number> {
  const box = (await chart(page).boundingBox())!;
  const at = async (dy: number) => {
    await page.mouse.click(box.x + 420, box.y + dy, { button: "right" });
    const text = (await page.getByTestId("alert-here").textContent()) ?? "";
    await page.keyboard.press("Escape");
    return Number(text.split("·")[1]);
  };
  const [top, bottom] = [await at(40), await at(340)];
  return (price) => box.y + 40 + ((top - price) / (top - bottom)) * 300;
}

/** A point on the lines of the plan: between the last candle and the price scale. */
async function planX(page: Page): Promise<number> {
  const box = (await chart(page).boundingBox())!;
  return box.x + box.width - 110;
}

async function drag(page: Page, x: number, fromY: number, toY: number, drop = true) {
  await page.mouse.move(x, fromY);
  await page.mouse.down();
  await page.mouse.move(x, (fromY + toY) / 2, { steps: 4 });
  await page.mouse.move(x, toY, { steps: 4 });
  if (drop) await page.mouse.up();
}

test("the badge goes through the states of the server, and the rectangle comes with the Trigger", async ({ page }) => {
  const { rows, say } = await mockPumpFade(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-source", "network");
  await expect(badge(page)).toHaveCount(0);

  say(rows.trendAlive);
  await expect(badge(page)).toContainText("Тренд жив");
  await expect(page.getByTestId("reversal-card")).toHaveCount(0);
  await expect(chart(page)).toHaveAttribute("data-plan", "");

  say(rows.exhaustion);
  await expect(badge(page)).toContainText("Истощение роста");
  await expect(page.getByTestId("reversal-e")).toHaveText(`E ${Math.round(rows.exhaustion.e)}`);
  await expect(chart(page)).toHaveAttribute("data-plan-trigger", "105.05");
  await expect(chart(page)).toHaveAttribute("data-plan", "");
  await expect(page.getByTestId("reversal-history")).toContainText("нет данных");

  say(rows.trigger);
  await expect(badge(page)).toContainText("Триггер шорта");
  await expect(chart(page)).toHaveAttribute("data-plan", `${PLAN} grey`); // the stop is wide, TP1 gives 0.64R
  await expect(chart(page)).toHaveAttribute("data-plan-trigger", "");
  await expect(page.getByTestId("plan-warning")).toHaveText("стоп слишком широкий · не окупает издержки");

  // a backtest ended: the server sends the row again with what it gave for such plans
  say({ ...rows.trigger, history: { n: 312, tp1Share: 0.731, expectancyR: -0.14, seR: 0.01 } });
  await expect(page.getByTestId("reversal-history")).toHaveText("В похожих случаях: TP1 раньше SL в 73% (n = 312), ожидание −0,14 ± 0,02 R: на истории такие планы убыточны");

  // `X` (Ч on the Russian layout) hides the plan, the verdict stays; the choice is saved on the server
  await page.keyboard.press("KeyX");
  await expect(chart(page)).toHaveAttribute("data-plan", "");
  await expect(page.getByTestId("reversal-card")).toHaveCount(0);
  await expect(badge(page)).toContainText("Триггер шорта");
  await badge(page).click();
  await expect(chart(page)).toHaveAttribute("data-plan", `${PLAN} grey`);

  say(rows.cancelled);
  await expect(badge(page)).toContainText("новый экстремум 106.2");
  await expect(badge(page)).toHaveAttribute("data-state", "cancelled");
  await expect(chart(page)).toHaveAttribute("data-plan", `${PLAN} cancelled`);
  await expect(page.getByTestId("reversal-card")).toHaveCount(0);
  say(null);
  await expect(badge(page)).toHaveCount(0);
  await expect(chart(page)).toHaveAttribute("data-plan", "");
});

test("TP1 changes the card; the end of the plan says why and leaves it grey, also beside the next Setup", async ({ page }) => {
  const { rows, say } = await mockPumpFade(page);
  say(rows.trigger);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-source", "network");
  await expect(page.getByTestId("plan-exit")).toContainText("50% на TP1");
  await expect(page.getByTestId("plan-tp1")).toHaveCount(0);

  say({ ...rows.trigger, tp1At: Date.now() });
  await expect(page.getByTestId("plan-tp1")).toContainText("TP1 103.68 взят");
  await expect(page.getByTestId("plan-exit")).toContainText("30% на TP2, 20% на TP3");
  await expect(badge(page)).toContainText("TP1 взят, стоп в безубыток");
  await expect(chart(page)).toHaveAttribute("data-plan", `${PLAN} grey`);

  const ended = { id: rows.trigger.id, symbol: PUMP, ts: Date.now(), outcome: "tp3" as const, plan: rows.trigger.plan! };
  say(null, ended);
  await expect(page.getByTestId("reversal-ended")).toContainText("цена дошла до TP3 102.23");
  await expect(badge(page)).toHaveCount(0);
  await expect(page.getByTestId("reversal-card")).toHaveCount(0);
  await expect(chart(page)).toHaveAttribute("data-plan", `${PLAN} ended`);

  // the fade is a leg of its own
  say({ ...rows.trendAlive, id: "next", side: "long" }, ended);
  await expect(badge(page)).toContainText("Тренд жив");
  await expect(page.getByTestId("reversal-ended")).toBeVisible();
  await expect(chart(page)).toHaveAttribute("data-plan", `${PLAN} ended`);
  // `X` hides the drawing, the reason stays
  await page.keyboard.press("KeyX");
  await expect(chart(page)).toHaveAttribute("data-plan", "");
  await expect(page.getByTestId("reversal-ended")).toBeVisible();

  say(null);
  await expect(page.getByTestId("reversal-ended")).toHaveCount(0);
});

test("the page shows the state and E of the server, not its own", async ({ page }) => {
  const { rows, say } = await mockPumpFade(page);
  // the same candles, but the server says that the trend is alive
  say({ ...rows.exhaustion, state: "trendAlive", e: 7 });
  await page.goto("/");
  await expect(badge(page)).toContainText("Тренд жив");
  await expect(page.getByTestId("reversal-e")).toHaveText("E 7");
  await expect(chart(page)).toHaveAttribute("data-source", "network");
  await page.waitForTimeout(1500);
  await expect(badge(page)).toHaveAttribute("data-state", "trendAlive");
  await expect(chart(page)).toHaveAttribute("data-plan-trigger", "");
});

test("dragging SL recalculates R:R and the size to the tick; Esc and the button take it back", async ({ page }) => {
  const { rows, say } = await mockPumpFade(page);
  say(rows.trigger);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-plan", `${PLAN} grey`);
  await expect(chart(page)).toHaveAttribute("data-source", "network");
  await page.waitForTimeout(500); // the scale takes the plan in
  const toY = await priceToY(page);
  const x = await planX(page);

  await expect(page.getByTestId("check-noise")).toHaveAttribute("data-level", "ok");
  await drag(page, x, toY(106.17), toY(105.4));
  await expect(chart(page)).not.toHaveAttribute("data-plan", /grey/); // now it pays
  await expect(page.getByTestId("check-noise")).toHaveAttribute("data-level", /warn|bad/); // but it is near
  const [entry, sl, ...tp] = await drawn(page);
  expect(sl).toBeGreaterThan(105.3);
  expect(sl).toBeLessThan(105.5);
  expect(Number(sl.toFixed(2))).toBe(sl);
  expect([entry, ...tp]).toEqual([104.8, 103.68, 102.95, 102.23]);
  // by hand: the risk of a coin is the way to the stop and the costs
  const costs = costShare(rows.trigger.plan!.costs) * entry;
  const risk = sl - entry + costs;
  await expect(page.getByTestId("plan-rr")).toHaveText(tp.map((p) => ((entry - p - costs) / risk).toFixed(2)).join(" / "));
  const [qty, usdt] = [10 / risk, (10 / risk) * entry];
  const size = ((await page.getByTestId("plan-size").textContent()) ?? "").replace(/\s/g, "");
  expect(size).toBe(`${Number(qty.toPrecision(3))}PUMP·${Math.round(usdt)}USDT·риск10USDT`);

  // Esc during a drag puts the line back where it was taken; the scale is another one now
  const nowY = await priceToY(page);
  const before = await chart(page).getAttribute("data-plan");
  await drag(page, x, nowY(tp[0]), nowY(104.3), false);
  await expect(chart(page)).not.toHaveAttribute("data-plan", before!);
  await page.keyboard.press("Escape");
  await expect(chart(page)).toHaveAttribute("data-plan", before!);
  await page.mouse.up();

  await page.getByTestId("plan-reset").click();
  await expect(chart(page)).toHaveAttribute("data-plan", `${PLAN} grey`);
});

test("only a real drag on the chart moves a line: not the price scale, not a click, not after a lost release", async ({ page }) => {
  const { rows, say } = await mockPumpFade(page);
  say(rows.trigger);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-plan", `${PLAN} grey`);
  await expect(chart(page)).toHaveAttribute("data-source", "network");
  await page.waitForTimeout(500);
  const toY = await priceToY(page);
  const x = await planX(page);
  const box = (await chart(page).boundingBox())!;

  // a click with a shaking hand; it ends at `x`, clear of the «Алерт» button left of the pointer
  await page.mouse.move(x + 20, toY(103.68));
  await page.mouse.down();
  await page.mouse.move(x, toY(103.68) + 1, { steps: 3 });
  await page.mouse.up();
  await expect(chart(page)).toHaveAttribute("data-plan", `${PLAN} grey`);
  await expect(page.getByTestId("plan-reset")).toHaveCount(0);

  // another window takes the release: the line stays where it was then
  await page.waitForTimeout(600);
  await drag(page, x, toY(103.68), toY(103.4), false);
  await page.evaluate(() => window.addEventListener("mouseup", (e) => e.stopImmediatePropagation(), { capture: true, once: true }));
  await page.mouse.up();
  const left = await chart(page).getAttribute("data-plan");
  expect(left).not.toContain(PLAN);
  await page.mouse.move(x, toY(104.2), { steps: 4 });
  await expect(chart(page)).toHaveAttribute("data-plan", left!);
  await page.getByTestId("plan-reset").click();

  // the price scale at the height of the stop stretches as anywhere else; last, because the prices move with it
  await page.waitForTimeout(600);
  await drag(page, box.x + box.width - 25, toY(106.17), toY(106.17) + 30);
  await expect(chart(page)).toHaveAttribute("data-plan", `${PLAN} grey`);
});

test("«Алерт» on the stop line; with the alert there the stop can still be dragged", async ({ page }) => {
  const { rows, say } = await mockPumpFade(page);
  const server = await mockAlerts(page);
  // the stream of `mockPumpFade` again, over the one of the alerts
  await page.unroute("**/api/stream");
  const tickers = [PUMP, "BTCUSDT"].map((symbol) => ({ symbol, last: 100, change5mPct: null, change24hPct: 1, quoteVolume24h: 1e9 }));
  await page.route("**/api/stream", (route) => route.fulfill({
    status: 200, contentType: "text/event-stream",
    body: `retry: 600000\nevent: snapshot\ndata: ${JSON.stringify({ ts: Date.now(), tickers, impulses: [], reversals: [rows.trigger], alerts: [], firings: [] })}\n\n`,
  }));
  say(rows.trigger);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-plan", `${PLAN} grey`);
  await expect(chart(page)).toHaveAttribute("data-source", "network");
  await page.waitForTimeout(500);
  const toY = await priceToY(page);
  const x = await planX(page);

  await page.mouse.move(x, toY(106.17) - 40);
  await page.mouse.move(x, toY(106.17));
  const button = page.getByTestId("level-alert");
  await expect(button).toHaveText("Алерт · SL плана · 106.17");
  const target = (await button.boundingBox())!;
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 6 });
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => drawnAlerts(page)).toEqual(["106.17:cross:tick"]);
  expect(server.alerts).toMatchObject([{ symbol: PUMP, price: 106.17 }]);

  await page.waitForTimeout(600); // not the second half of a double click
  await drag(page, x, toY(106.17), toY(105.6));
  expect((await drawn(page))[1]).toBeLessThan(105.8);
  expect(await drawnAlerts(page)).toEqual(["106.17:cross:tick"]);
});

test("a click on an Impulse row opens the coin with the plan visible", async ({ page }) => {
  const { backend, rows, say } = await mockPumpFade(page, { settings: { lastSymbol: "BTCUSDT", reversalPlan: false } });
  say(rows.trigger);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-source", "network");
  await expect(badge(page)).toHaveCount(0); // it is not a Setup of BTC
  await page.locator("body").press("r");
  await page.getByTestId("recommended-tab-impulse").click();
  await page.getByTestId("impulse-row").click();
  await expect(page.getByTestId("symbol")).toHaveText(PUMP);
  await expect(chart(page)).toHaveAttribute("data-plan", `${PLAN} grey`);
  await expect(page.getByTestId("reversal-card")).toBeVisible();
  await expect.poll(() => backend.settingsPuts.some((p) => p.reversalPlan === true)).toBe(true);
});
