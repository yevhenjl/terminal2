import { expect, test, type Page } from "@playwright/test";
import { DEFAULTS } from "../config/defaults";
import { lastSwingLeg } from "../lib/fib/zigzag";
import { makeCandles, mockBackend, type Backend } from "./support/backend";

// PRD §7: the Fib grid on the last closed candle, rebuilt at the close, `F` toggle, `Alt+click` anchor

const chart = (page: Page) => page.getByTestId("candle-chart");
const level = async (page: Page, k: number) => {
  const text = (await chart(page).getAttribute("data-fib-levels")) ?? "";
  return Number(text.split(" ").find((p) => p.startsWith(`${k}:`))?.split(":")[1]);
};

function closeForming(backend: Backend, h: number, l: number) {
  const forming = makeCandles("5m", 1)[0];
  backend.push({
    e: "kline", E: Date.now(), s: "BTCUSDT",
    k: {
      t: forming.t, T: forming.t + 299_999, s: "BTCUSDT", i: "5m", o: String(l + 10), c: String(h - 10), h: String(h), l: String(l),
      v: "20", n: 500, x: true, q: "900000", V: "9", Q: "400000", B: "0", f: 1, L: 2,
    },
  });
  return forming.t;
}

test("the grid stands on the last closed candle and moves to the next one at its close", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect.poll(() => backend.messages.some((m) => m.params.includes("btcusdt@kline_5m"))).toBe(true);

  const candles = makeCandles("5m", 2);
  const closed = candles[0];
  await expect(chart(page)).toHaveAttribute("data-fib", "on");
  await expect(chart(page)).toHaveAttribute("data-fib-anchor-t", String(closed.t));
  await expect(chart(page)).toHaveAttribute("data-fib-anchor", "auto");
  // green candle, «Продолжение»: Low + R·k on the 0.10 tick
  const r = closed.h - closed.l;
  expect(await level(page, 1.414)).toBeCloseTo(Math.round((closed.l + r * 1.414) * 10) / 10, 6);
  expect(await level(page, 1.618)).toBeCloseTo(Math.round((closed.l + r * 1.618) * 10) / 10, 6);

  const t = closeForming(backend, 46_000, 45_900);
  await expect(chart(page)).toHaveAttribute("data-fib-anchor-t", String(t), { timeout: 1000 });
  expect(await level(page, 1.618)).toBe(46_061.8);
});

test("F and the «Фибо» button hide and show the grid, and the choice is saved", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-fib", "on");
  await expect(page.getByTestId("fib-toggle")).toHaveAttribute("aria-pressed", "true");

  await page.keyboard.press("f");
  await expect(chart(page)).toHaveAttribute("data-fib", "off");
  await expect(page.getByTestId("fib-toggle")).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => backend.settingsPuts.at(-1)?.fibShow).toBe(false);

  await page.getByTestId("fib-toggle").click();
  await expect(chart(page)).toHaveAttribute("data-fib", "on");
  await expect.poll(() => backend.settingsPuts.at(-1)?.fibShow).toBe(true);
});

test("«Откат» mirrors the grid; the forming candle setting moves the anchor to it", async ({ page }) => {
  await mockBackend(page, { settings: { fibOrientation: "retracement", fibForming: true } });
  await page.goto("/");
  const forming = makeCandles("5m", 1)[0];
  await expect(chart(page)).toHaveAttribute("data-fib-anchor-t", String(forming.t));
  const r = forming.h - forming.l;
  expect(await level(page, 1.618)).toBeCloseTo(Math.round((forming.h - r * 1.618) * 10) / 10, 6);
});

test("Alt+click on a candle anchors the grid there; Alt+click on empty space returns to auto", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await expect.poll(() => backend.messages.some((m) => m.params.includes("btcusdt@kline_5m"))).toBe(true);
  const [older] = makeCandles("5m", 3);
  // the coordinates are refreshed every 500 ms: wait until the first zoom has settled
  let xy = "";
  await expect.poll(async () => {
    const prev = xy;
    xy = (await chart(page).getAttribute("data-fib-anchor-xy")) ?? "";
    return /^\d+,\d+$/.test(xy) && xy === prev;
  }, { intervals: [600] }).toBe(true);
  const [x, y] = xy.split(",").map(Number);
  const spacing = Number(await chart(page).getAttribute("data-bar-spacing"));
  const box = (await chart(page).boundingBox())!;

  // the candle before the auto anchor: synthetic neighbours differ by < 30 in their middle, half their range
  await page.keyboard.down("Alt");
  await page.mouse.click(box.x + x - spacing, box.y + y);
  await page.keyboard.up("Alt");
  await expect(chart(page)).toHaveAttribute("data-fib-anchor", "manual");
  await expect(chart(page)).toHaveAttribute("data-fib-anchor-t", String(older.t));

  // the close of the next candle does not move a manual anchor
  closeForming(backend, 46_000, 45_900);
  await page.waitForTimeout(700);
  await expect(chart(page)).toHaveAttribute("data-fib-anchor-t", String(older.t));

  await page.keyboard.down("Alt");
  await page.mouse.click(box.x + 20, box.y + 8);
  await page.keyboard.up("Alt");
  await expect(chart(page)).toHaveAttribute("data-fib-anchor", "auto");
  await expect(chart(page)).toHaveAttribute("data-fib-anchor-t", String(makeCandles("5m", 1)[0].t));
});

test("Z switches the anchor to the last Swing Leg and back, and the choice is saved", async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-fib-anchor", "auto");
  await expect(page.getByTestId("fib-anchor-toggle")).toHaveAttribute("aria-pressed", "false");

  await page.keyboard.press("z");
  await expect(chart(page)).toHaveAttribute("data-fib-anchor", "leg");
  await expect(page.getByTestId("fib-anchor-toggle")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => backend.settingsPuts.at(-1)?.fibAnchor).toBe("swingLeg");

  // the same leg the ZigZag finds on the served candles (the forming one left out)
  const closed = makeCandles("5m", 300).filter((c) => c.closed);
  const leg = lastSwingLeg(closed, DEFAULTS.fib.zigzag);
  expect(leg).not.toBeNull();
  const { a, b } = leg!;
  // independent of the ZigZag code: A and B are a trough and a peak (or the reverse) of the served sine, > 2·ATR apart
  const near = (i: number) => closed.slice(Math.max(0, i - 5), i + 6);
  for (const p of [a, b]) {
    expect(p.price).toBe(p.kind === "high" ? Math.max(...near(p.index).map((c) => c.h)) : Math.min(...near(p.index).map((c) => c.l)));
  }
  expect(a.kind).not.toBe(b.kind);
  await expect(chart(page)).toHaveAttribute(
    "data-fib-leg", `${closed[a.index].t}:${a.price} ${closed[b.index].t}:${b.price}`,
  );
  await expect(chart(page)).toHaveAttribute("data-fib-anchor-t", String(closed[b.index].t));
  // Extension: P(k) = A + (B − A)·k, rounded to the tick 0.1
  expect(await level(page, 1.618)).toBeCloseTo(Math.round((a.price + (b.price - a.price) * 1.618) * 10) / 10, 6);

  await page.getByTestId("fib-anchor-toggle").click();
  await expect(chart(page)).toHaveAttribute("data-fib-anchor", "auto");
  await expect(chart(page)).toHaveAttribute("data-fib-leg", "");
  await expect.poll(() => backend.settingsPuts.at(-1)?.fibAnchor).toBe("candle");
});

test("a saved «Колено» anchor is back after a reload", async ({ page }) => {
  await mockBackend(page, { settings: { fibAnchor: "swingLeg" } });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-fib-anchor", "leg");
  await expect(page.getByTestId("fib-anchor-toggle")).toHaveAttribute("aria-pressed", "true");
});
