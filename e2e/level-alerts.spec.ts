import { expect, test, type Page } from "@playwright/test";
import { DEFAULTS } from "../config/defaults";
import { drawnAlerts, mockAlerts } from "./support/alerts";
import { makeCandles, mockBackend } from "./support/backend";
import { bins, bookMid, bringBookIntoView, layLargeBid } from "./support/book";
import { mockSettings } from "./support/settings";

// Ticket 35, PRD §13.4: «Алерт» at a Fib level, a period level, an HTF Zone and a Wall, at the exact price of the level

const chart = (page: Page) => page.getByTestId("candle-chart");
const button = (page: Page) => page.getByTestId("level-alert");

/** Height of a price in the page, from the prices «Алерт здесь» names at two heights. */
async function priceToY(page: Page): Promise<(price: number) => number> {
  const box = (await chart(page).boundingBox())!;
  const at = async (dy: number) => {
    await page.mouse.click(box.x + 100, box.y + dy, { button: "right" });
    const text = (await page.getByTestId("alert-here").textContent()) ?? "";
    await page.keyboard.press("Escape");
    return Number(text.split("·")[1]);
  };
  const [top, bottom] = [await at(40), await at(340)];
  return (price) => box.y + 40 + ((top - price) / (top - bottom)) * 300;
}

/** Rests the pointer on the line of `price`, crosses to the button beside it and clicks. */
async function clickButtonAt(page: Page, x: number, y: number, price: number, clickCount = 1) {
  await page.mouse.move(x, y - 40);
  await page.mouse.move(x, y);
  await expect(button(page)).toHaveAttribute("data-price", String(price));
  const target = (await button(page).boundingBox())!;
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 6 });
  await page.waitForTimeout(500); // longer than the button waits for a pointer that went elsewhere
  await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2, { clickCount, delay: 100 });
}

const created = { symbol: "BTCUSDT", kind: "cross", trigger: "tick", repeat: false };

test("a Fib level: the button comes up on its line and puts the alert at its price, once", async ({ page }) => {
  await mockBackend(page, { settings: { htfLevels: "off", bookShow: false } });
  const server = await mockAlerts(page, [], [], 1500);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-source", "network");
  await expect(chart(page)).toHaveAttribute("data-fib-anchor-xy", /\d/);
  const levels = ((await chart(page).getAttribute("data-fib-levels")) ?? "").split(" ").map((l) => l.split(":").map(Number));
  const price = levels.find(([k]) => k === 1.618)![1];
  const y = (await priceToY(page))(price);
  const box = (await chart(page).boundingBox())!;
  const anchorX = Number((await chart(page).getAttribute("data-fib-anchor-xy"))!.split(",")[0]);

  // the line starts at the anchor candle: left of it there is nothing to put an alert on
  await page.mouse.move(box.x + anchorX - 60, y);
  await page.waitForTimeout(400);
  await expect(button(page)).toHaveCount(0);
  // a native drag elsewhere in the page ends without a `mouseup`
  await page.evaluate(() => document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  await clickButtonAt(page, box.x + anchorX + 25, y, price);

  // no second button: neither while the server has not answered, nor with the alert there
  const hoverAgain = async () => {
    await page.mouse.move(box.x + anchorX + 25, y - 60);
    await page.mouse.move(box.x + anchorX + 25, y);
    await page.waitForTimeout(400);
    await expect(button(page)).toHaveCount(0, { timeout: 1 });
  };
  await hoverAgain();
  expect(server.alerts).toHaveLength(0);
  await expect.poll(() => drawnAlerts(page)).toEqual([`${price}:cross:tick`]);
  await hoverAgain();
  expect(server.alerts).toHaveLength(1);
  expect(server.alerts[0]).toMatchObject({ ...created, price });
});

test("beside the order book strip only the text of a Fib level is left: it has the button too", async ({ page }) => {
  await mockBackend(page, { settings: { htfLevels: "off", bookShow: true } });
  const server = await mockAlerts(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-source", "network");
  await expect(chart(page)).toHaveAttribute("data-fib-anchor-xy", /\d/);
  const price = Number(((await chart(page).getAttribute("data-fib-levels")) ?? "").match(/1\.618:([\d.]+)/)![1]);
  const y = (await priceToY(page))(price);
  const box = (await chart(page).boundingBox())!;
  const scale = Number(await page.getByTestId("book-source").evaluate((el) => parseFloat((el as HTMLElement).style.right)));
  // the middle of «1.618 — price», which stands on its line, left of the strip
  await clickButtonAt(page, box.x + box.width - scale - DEFAULTS.book.strip.widthPx - 40, y - 8, price, 2);
  await expect.poll(() => drawnAlerts(page)).toEqual([`${price}:cross:tick`]);
  expect(server.alerts).toHaveLength(1);
  // the second half of a double click does not open the menu of the new alert
  await expect(page.getByTestId("alert-editor")).toHaveCount(0);
});

test("a period level and both edges of an HTF Zone", async ({ page }) => {
  // the days of the levels test, lower: a pivot every 20th day makes one resistance above the flat days
  const htfCandles = {
    "1d": (limit: number) => makeCandles("1d", limit).map((k, i) => {
      const phase = (limit - 1 - i + 15) % 20;
      const ohlc = phase === 0 ? { o: 45_000, c: 45_110, h: 45_180, l: 44_950 }
        : phase === 19 ? { o: 45_110, c: 44_700, h: 45_120, l: 44_650 }
          : { o: 45_000, c: 45_000, h: 45_080, l: 44_900 };
      return { ...k, ...ohlc };
    }),
  };
  await mockBackend(page, { settings: { htfLevels: "1d", fibShow: false, bookShow: false }, htfCandles });
  const server = await mockAlerts(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-source", "network");
  await expect(chart(page)).toHaveAttribute("data-htf-zones", /:R:/);
  const zone = (await chart(page).getAttribute("data-htf-zones"))!.split(" ").find((z) => z.includes(":R:"))!;
  const [lo, hi] = zone.split(":")[0].split("-").map(Number);
  await expect(chart(page)).toHaveAttribute("data-htf-levels", /PH:45080 /);
  const toY = await priceToY(page);
  const box = (await chart(page).boundingBox())!;

  const prices = [45_080, lo, hi];
  for (const [i, price] of prices.entries()) {
    // on the right half the button stands left of the pointer
    await clickButtonAt(page, box.x + (i === 0 ? 150 : box.width - 200), toY(price), price);
    await expect.poll(() => server.alerts.map((a) => a.price)).toEqual(prices.slice(0, i + 1));
  }
  expect(server.alerts[1]).toMatchObject(created);

  // `L` takes the levels away, and the button with them
  await page.mouse.move(box.x + 150, toY(44_900) - 40);
  await page.mouse.move(box.x + 150, toY(44_900));
  await expect(button(page)).toContainText("1д PL");
  await page.keyboard.press("l"); // 1d → 1w
  await page.keyboard.press("l"); // 1w → off
  await expect(button(page)).toHaveCount(0);
});

test("a Wall: its tooltip stays for the pointer, and its button puts the alert at the edge the price comes to first", async ({ page }) => {
  await mockSettings(page, { fibShow: false });
  await layLargeBid(page, 3000);
  const server = await mockAlerts(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-book-exchanges", "bybit:live binance:live", { timeout: 30_000 });
  await bringBookIntoView(page);
  await expect.poll(async () => (await bins(page)).some(([from]) => Math.abs(from / bookMid - 1) < 0.002), { timeout: 20_000 }).toBe(true);
  // the largest Wall is ours; its bin holds whole ticks of 0.1 up to its upper edge, not included
  const wallFrom = async () => {
    const walls = ((await chart(page).getAttribute("data-book-walls")) ?? "").split(" ").map((w) => w.split(":"));
    const [side, from] = walls.sort((a, b) => Number(b[2]) - Number(a[2]))[0];
    return side === "bid" ? Number(from) : null;
  };
  await expect.poll(wallFrom).not.toBeNull();
  const from = (await wallFrom())!;
  const step = Number(await chart(page).getAttribute("data-book-step"));
  const price = Number((from + step - 0.1).toFixed(1));

  const y = (await priceToY(page))(from + step / 2);
  const box = (await chart(page).boundingBox())!;
  await page.mouse.move(box.x + box.width - 80, y);
  const wallButton = page.getByTestId("wall-alert");
  await expect(wallButton).toHaveAttribute("data-price", String(price));
  const target = (await wallButton.boundingBox())!;
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
  await page.waitForTimeout(500);
  await expect(page.getByTestId("book-tooltip-wall")).toContainText("Плотность");
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => drawnAlerts(page)).toEqual([`${price}:cross:tick`]);
  expect(server.alerts).toHaveLength(1);
  expect(server.alerts[0]).toMatchObject({ ...created, price });

  // back on the Wall its tooltip has no button and is out of the way of the pointer
  await page.mouse.move(box.x + 100, y - 100);
  await page.mouse.move(box.x + box.width - 80, y);
  await expect(page.getByTestId("book-tooltip-wall")).toBeVisible();
  await expect(wallButton).toHaveCount(0);
  await expect(page.getByTestId("book-tooltip")).toHaveCSS("pointer-events", "none");
});
