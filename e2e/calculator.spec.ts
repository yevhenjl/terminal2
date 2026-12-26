import { expect, test, type Page } from "@playwright/test";
import { manualPlan } from "../lib/reversal/manual";
import { costShare } from "../lib/reversal/plan";
import { candlesAt, MIN, PUMP_AT } from "../lib/reversal/testing/pump-fade";
import { drawnAlerts, mockAlerts } from "./support/alerts";
import { mockPumpFade } from "./support/pump-fade";

// Ticket 39, PRD §10.7 «Калькулятор позиции для ручного плана»: Shift+click sets the entry, the next click the stop.

const chart = (page: Page) => page.getByTestId("candle-chart");
const card = (page: Page) => page.getByTestId("calculator-card");
const SERVER_PLAN = "short 104.8 106.17 103.68 102.95 102.23 grey";
/** End of the candle that the entries stand on: minutes 15 to 20 of the pump. */
const CLOSED_AT = PUMP_AT + 20 * MIN;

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

/**
 * The middle of the candle of minutes 15 to 20, the last but one. The Fib grid stands on it, or on the last one when that
 * is over by the clock of the test.
 */
async function closedCandleX(page: Page): Promise<number> {
  const read = async (name: string) => (await chart(page).getAttribute(name)) ?? "";
  // the first range of the view settles within half a second
  let last = "";
  await expect.poll(async () => {
    const [before, now] = [last, await read("data-fib-anchor-xy")];
    last = now;
    return now !== "" && now === before;
  }, { intervals: [600] }).toBe(true);
  const onLast = (await read("data-fib-anchor-t")) === (await read("data-last-t"));
  return (await chart(page).boundingBox())!.x + parseInt(await read("data-fib-anchor-xy")) - (onLast ? Number(await read("data-bar-spacing")) : 0);
}

async function shiftClick(page: Page, x: number, y: number) {
  await page.keyboard.down("Shift");
  await page.mouse.click(x, y);
  await page.keyboard.up("Shift");
}

async function open(page: Page) {
  const mock = await mockPumpFade(page, { settings: { fibShow: true } });
  return { ...mock, start: async () => {
    await page.goto("/");
    await expect(chart(page)).toHaveAttribute("data-source", "network");
    return { x: await closedCandleX(page), toY: await priceToY(page) };
  } };
}

test("Shift+click, then a click: the plan of the pure function on the same candles, with no Signal; Esc cancels", async ({ page }) => {
  const { start } = await open(page);
  const { x, toY } = await start();
  await expect(card(page)).toHaveCount(0);

  await shiftClick(page, x, toY(104.8));
  await expect(page.getByTestId("calculator-step")).toContainText("Кликните цену стопа");
  const armedAt = Number(await chart(page).getAttribute("data-plan-entry"));
  expect(Math.abs(armedAt - 104.8)).toBeLessThan(0.05);
  // at once, within the half second in which the chart itself would take it for a double click
  await page.mouse.click(x - 60, toY(105.3));
  await expect(chart(page)).toHaveAttribute("data-plan", /^short /);
  await expect(chart(page)).toHaveAttribute("data-plan-entry", "");

  const [entry, sl, ...tp] = await drawn(page);
  expect(entry).toBe(armedAt);
  expect(Math.abs(sl - 105.3)).toBeLessThan(0.05);
  const { plan } = manualPlan({
    entry, sl, entryT: CLOSED_AT, candles5m: candlesAt(CLOSED_AT, 5, 300).closed, candles1m: candlesAt(CLOSED_AT, 1, 300).closed,
    tickSize: "0.01", spreadBps: null, takerFeeBps: 5, riskUsdt: 10, zones: [],
  })!;
  expect(tp).toEqual(plan.tp);
  await expect(page.getByTestId("plan-rr")).toHaveText(plan.rrNet.map((r) => r.toFixed(2)).join(" / "));
  const size = ((await page.getByTestId("plan-size").textContent()) ?? "").replace(/\s/g, "");
  expect(size).toBe(`${Number(plan.sizeQty.toPrecision(3))}PUMP·${Math.round(plan.sizeUsdt)}USDT·риск10USDT`);
  await expect(page.getByTestId("calculator-takes")).toContainText("Тейки по колену 99.9 → 106");
  // «Проверка»: half a point to the stop, and the minutes of the pump are 0.4 long
  await expect(page.getByTestId("check-noise")).toHaveAttribute("data-level", "bad");
  await expect(page.getByTestId("check-margin")).toContainText("изолированная: плечо до ×");
  const needed = (rr: number) => `нужно ${Math.round(100 / (1 + rr))}% сделок`;
  await expect(page.getByTestId("check-tp1")).toContainText(needed(plan.rrNet[0]));

  // its lines are dragged like those of a Trigger
  await page.waitForTimeout(600);
  const nowY = await priceToY(page);
  const box = (await chart(page).boundingBox())!;
  const lineX = box.x + box.width - 110;
  await page.mouse.move(lineX, nowY(sl));
  await page.mouse.down();
  await page.mouse.move(lineX, nowY(sl + 0.4), { steps: 6 });
  await page.mouse.up();
  const [, moved] = await drawn(page);
  expect(moved).toBeGreaterThan(sl + 0.2);
  await expect(page.getByTestId("check-noise")).toHaveAttribute("data-level", "warn");
  const costs = costShare(plan.costs) * entry;
  await expect(page.getByTestId("check-tp1")).toContainText(needed((entry - tp[0] - costs) / (moved - entry + costs)));
  await expect(page.getByTestId("plan-rr")).toHaveText(tp.map((p) => ((entry - p - costs) / (moved - entry + costs)).toFixed(2)).join(" / "));

  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await expect(chart(page)).toHaveAttribute("data-plan", "");
  // and a plain click is only a click again
  await page.mouse.click(x, nowY(104));
  await expect(card(page)).toHaveCount(0);
});

test("a stop under the entry is a long; Esc also ends it before the stop, and before an open panel", async ({ page }) => {
  const { start } = await open(page);
  const { x, toY } = await start();
  await page.locator("body").press("r");
  await expect(page.getByTestId("recommended-tab-impulse")).toBeVisible();
  await shiftClick(page, (await chart(page).boundingBox())!.x + 250, toY(104.8)); // the panel covers the rest
  await expect(card(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByTestId("recommended-tab-impulse")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("recommended-tab-impulse")).toHaveCount(0);

  await shiftClick(page, x, toY(104.8));
  await page.mouse.click(x, toY(104.4));
  await expect(chart(page)).toHaveAttribute("data-plan", /^long /);
  await expect(page.getByTestId("calculator-side")).toHaveText("лонг");
  // Shift+click again starts over
  await shiftClick(page, x, toY(105));
  await expect(page.getByTestId("calculator-step")).toContainText("Кликните цену стопа");
  await expect(chart(page)).toHaveAttribute("data-plan", "");
});

test("while it waits for the stop the chart still pans, and a press on an alert's line sets the stop", async ({ page }) => {
  const { start } = await open(page);
  await mockAlerts(page);
  const { x, toY } = await start();
  await page.mouse.move(x - 100, toY(105.3));
  await page.keyboard.press("a");
  await expect.poll(() => drawnAlerts(page)).toHaveLength(1);
  const alertAt = Number((await drawnAlerts(page))[0].split(":")[0]);
  await shiftClick(page, x, toY(104.8));
  await page.mouse.move(x - 100, toY(104));
  await page.mouse.down();
  await page.mouse.move(x - 140, toY(104) + 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId("calculator-step")).toContainText("Кликните цену стопа");

  // nor does the press that only closes a menu
  await page.waitForTimeout(600);
  const nowY = await priceToY(page);
  await page.mouse.click(x - 100, nowY(104), { button: "right" });
  await expect(page.getByTestId("alert-here")).toBeVisible();
  await page.mouse.click(x - 200, nowY(103));
  await expect(page.getByTestId("alert-here")).toHaveCount(0);
  await expect(page.getByTestId("calculator-step")).toContainText("Кликните цену стопа");

  await page.mouse.click(x - 100, nowY(alertAt));
  await expect(chart(page)).toHaveAttribute("data-plan", /^short /);
  expect(Math.abs((await drawn(page))[1] - alertAt)).toBeLessThan(0.05);
  await expect(page.getByTestId("alert-editor")).toHaveCount(0);
});

test("over a Trigger its plan stands in for the server's one, and Esc brings that back", async ({ page }) => {
  const { start, rows, say } = await open(page);
  say(rows.trigger);
  const { x, toY } = await start();
  await expect(chart(page)).toHaveAttribute("data-plan", SERVER_PLAN);
  await expect(page.getByTestId("reversal-card")).toBeVisible();
  await shiftClick(page, x, toY(104.2));
  await expect(chart(page)).toHaveAttribute("data-plan", "");
  await expect(page.getByTestId("reversal-card")).toHaveCount(0);
  await expect(page.getByTestId("reversal-badge")).toContainText("Триггер шорта");
  await page.mouse.click(x, toY(104.7));
  await expect(chart(page)).toHaveAttribute("data-plan", /^short 104\.[12]/);
  await page.keyboard.press("Escape");
  await expect(chart(page)).toHaveAttribute("data-plan", SERVER_PLAN);
  await expect(page.getByTestId("reversal-card")).toBeVisible();
});

test("over a plan that ended it stands alone too: the reason stays, the grey plan comes back after Esc", async ({ page }) => {
  const { start, rows, say } = await open(page);
  say(null, { id: rows.trigger.id, symbol: rows.trigger.symbol, ts: Date.now(), outcome: "tp3", plan: rows.trigger.plan! });
  const { x, toY } = await start();
  await expect(chart(page)).toHaveAttribute("data-plan", / ended$/);
  await shiftClick(page, x, toY(104.2));
  await expect(chart(page)).toHaveAttribute("data-plan", "");
  await expect(page.getByTestId("reversal-ended")).toBeVisible();
  await page.mouse.click(x, toY(104.7));
  await expect(chart(page)).toHaveAttribute("data-plan", /^short 104\.[12]/);
  await expect(chart(page)).not.toHaveAttribute("data-plan", / ended$/);
  await expect(page.getByTestId("plan-tp1")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(chart(page)).toHaveAttribute("data-plan", / ended$/);
});

test("«Одним тейком»: one line that the buttons and a drag move, and «Записать» sends the plan as drawn", async ({ page }) => {
  const sent: Record<string, unknown>[] = [];
  await mockPumpFade(page, { settings: { fibShow: true, exitMode: "single" } });
  await page.route("**/api/trades", async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { trade: { kind: "market", entry: 104.71 } } });
  });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-source", "network");
  const [x, toY] = [await closedCandleX(page), await priceToY(page)];
  await shiftClick(page, x, toY(104.8));
  await page.mouse.click(x - 60, toY(105.3));
  await expect(chart(page)).toHaveAttribute("data-plan", /^short /);

  // entry, stop and the only take
  const [entry, sl, tp, more] = await drawn(page);
  expect(more).toBeUndefined();
  await expect(page.getByTestId("plan-rr")).toHaveText(/^2\.0\d$/);
  await expect(page.getByTestId("plan-exit")).toContainText("весь объём на TP");
  await expect(page.getByTestId("check-tp1")).toContainText("нужно 33% сделок");
  await page.getByTestId("calculator-take-r").getByRole("button", { name: "3R" }).click();
  await expect(page.getByTestId("plan-rr")).toHaveText(/^3\.0\d$/);
  expect((await drawn(page))[2]).toBeLessThan(tp);

  await page.getByTestId("calculator-record").getByRole("button", { name: "Записать" }).click();
  await expect(page.getByTestId("calculator-record")).toContainText("Записано, вход по рынку 104.71");
  const shown = (await drawn(page))[2];
  expect(sent).toEqual([expect.objectContaining({ symbol: "PUMPUSDT", side: "short", entry, sl, tp: [shown, shown, shown], exit: "single" })]);
});
