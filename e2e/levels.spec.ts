import { expect, test, type Page } from "@playwright/test";
import { makeCandles, mockBackend, type Backend } from "./support/backend";

// PRD §5 «Уровни старшего таймфрейма», Layer 1: PH / PL / O / PM / naked POC of the previous 4h / 1d / 1w period,
// header switch «Уровни: 4ч · 1д · 1н · Выкл», `L` cycles it

const chart = (page: Page) => page.getByTestId("candle-chart");
const DAY = 86_400_000;

async function levels(page: Page): Promise<Record<string, string[]>> {
  const text = (await chart(page).getAttribute("data-htf-levels")) ?? "";
  return Object.fromEntries(text.split(" ").filter(Boolean).map((p) => {
    const [kind, ...rest] = p.split(":");
    return [kind, rest];
  }));
}

/** Open times of the previous and the current period the page drew (not our clock: a boundary may pass meanwhile). */
async function period(page: Page): Promise<[number, number]> {
  const [prev, cur] = ((await chart(page).getAttribute("data-htf-period")) ?? "").split(":").map(Number);
  return [prev, cur];
}

/** The served candle of `htf` that opens at `t` (the mock's candles depend only on their open time). */
const servedAt = (htf: "4h" | "1d" | "1w", t: number) => makeCandles(htf, 1, t)[0];

/** A live `@kline_1d` event for the day opening at `t` with the given High / Low. */
function pushDay(backend: Backend, t: number, h: number, l: number) {
  backend.push({
    e: "kline", E: Date.now(), s: "BTCUSDT",
    k: {
      t, T: t + DAY - 1, s: "BTCUSDT", i: "1d", o: String(l + 1), c: String(h - 1), h: String(h), l: String(l),
      v: "20", n: 500, x: false, q: "900000", V: "9", Q: "400000", B: "0", f: 1, L: 2,
    },
  });
}

/**
 * Clicks a switch button inside the page and resolves with the ms until `data-htf-period` shows a period of `stepMs`
 * (measured in the page, so Playwright's polling does not add to it).
 */
async function timedSwitch(page: Page, testId: string, stepMs: number): Promise<number> {
  return page.evaluate(({ testId, stepMs }) => new Promise<number>((resolve, reject) => {
    const el = document.querySelector<HTMLElement>('[data-testid="candle-chart"]')!;
    const done = () => {
      const [prev, cur] = (el.dataset.htfPeriod ?? "").split(":").map(Number);
      return cur - prev === stepMs;
    };
    const start = performance.now();
    const observer = new MutationObserver(() => {
      if (!done()) return;
      observer.disconnect();
      resolve(performance.now() - start);
    });
    observer.observe(el, { attributes: true, attributeFilter: ["data-htf-period"] });
    setTimeout(() => { observer.disconnect(); reject(new Error("no redraw within 5 s")); }, 5000);
    document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!.click();
  }), { testId, stepMs });
}

test("1d levels equal the previous REST day, POC comes from its 5m candles and fades after a touch", async ({ page }) => {
  const backend = await mockBackend(page, { settings: { htfLevels: "1d" } });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect(chart(page)).toHaveAttribute("data-htf", "1d");
  await expect(page.getByTestId("htf-levels-1d")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await levels(page)).POC).toBeTruthy();

  const [prevT, curT] = await period(page);
  expect(curT - prevT).toBe(DAY);
  const prev = servedAt("1d", prevT);
  const cur = servedAt("1d", curT);
  const got = await levels(page);
  expect(Number(got.PH[0])).toBe(prev.h);
  expect(Number(got.PL[0])).toBe(prev.l);
  expect(Number(got.PM[0])).toBe((prev.h + prev.l) / 2);
  expect(Number(got.O[0])).toBe(cur.o);
  expect(got.PC).toBeUndefined(); // off by default

  // REST: 365 daily candles, then the 288 5m candles of the previous day; the live daily kline on the shared socket
  expect(backend.klinesRequests).toContainEqual({ tf: "1d", limit: 365 });
  await expect.poll(() => backend.klinesRequests).toContainEqual({ tf: "5m", limit: 288, endTime: cur.t - 1 });
  await expect.poll(() => backend.messages.some((m) => m.params.includes("btcusdt@kline_1d"))).toBe(true);

  // the POC lies inside the previous day's 5m range; the live day moves away from it, then trades through it
  const poc = Number(got.POC[0]);
  const fiveMinute = makeCandles("5m", 288, cur.t - 1);
  expect(poc).toBeGreaterThanOrEqual(Math.min(...fiveMinute.map((k) => k.l)));
  expect(poc).toBeLessThanOrEqual(Math.max(...fiveMinute.map((k) => k.h)));
  pushDay(backend, cur.t, poc + 600, poc + 500);
  await expect.poll(async () => (await levels(page)).POC?.[1]).toBe("naked");
  pushDay(backend, cur.t, poc + 600, poc - 1);
  await expect.poll(async () => (await levels(page)).POC?.[1]).toBe("touched");
  // the live candle moves the open of the current period
  expect(Number((await levels(page)).O[0])).toBe(poc);
});

test("switching 4h / 1d / 1w redraws within 300 ms without reloading the chart, «Выкл» clears all, L cycles", async ({ page }) => {
  const backend = await mockBackend(page, { settings: { htfLevels: "1d" } });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect.poll(async () => (await levels(page)).PH).toBeTruthy();
  const chartLoads = () => backend.klinesRequests.filter((r) => r.tf === "5m" && r.endTime === undefined).length;
  const loadsBefore = chartLoads();

  // the first look at 4h and 1w loads them; 1d comes back from the cache
  expect(await timedSwitch(page, "htf-levels-4h", 14_400_000)).toBeLessThan(300);
  await expect.poll(() => backend.settingsPuts.at(-1)?.htfLevels).toBe("4h");
  const h4 = servedAt("4h", (await period(page))[0]);
  expect(Number((await levels(page)).PH[0])).toBe(h4.h);
  expect(await timedSwitch(page, "htf-levels-1w", 7 * DAY)).toBeLessThan(300);
  const week = servedAt("1w", (await period(page))[0]);
  expect(new Date(week.t).getUTCDay()).toBe(1);
  expect(Number((await levels(page)).PL[0])).toBe(week.l);
  await expect.poll(() => backend.klinesRequests).toContainEqual({ tf: "1h", limit: 168, endTime: week.t + 7 * DAY - 1 });
  expect(await timedSwitch(page, "htf-levels-1d", DAY)).toBeLessThan(300);

  // «Выкл» removes every line at once and stops the stream
  await page.getByTestId("htf-levels-off").click();
  await expect(chart(page)).toHaveAttribute("data-htf", "off");
  await expect(chart(page)).toHaveAttribute("data-htf-levels", "");
  await expect.poll(() => backend.settingsPuts.at(-1)?.htfLevels).toBe("off");
  await expect.poll(() => backend.messages.some((m) => m.method === "UNSUBSCRIBE" && m.params.includes("btcusdt@kline_1d"))).toBe(true);

  // L: off → 4h → 1d
  await page.keyboard.press("l");
  await expect(chart(page)).toHaveAttribute("data-htf", "4h");
  await page.keyboard.press("l");
  await expect(chart(page)).toHaveAttribute("data-htf", "1d");
  await expect.poll(() => backend.settingsPuts.at(-1)?.htfLevels).toBe("1d");
  await expect.poll(async () => (await levels(page)).PH).toBeTruthy();

  // the candles were never reloaded
  expect(chartLoads()).toBe(loadsBefore);
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
});

test("Layer 2: a resistance the daily candles turned back three times shows as a zone «R» with its strength; «Выкл» clears it", async ({ page }) => {
  // flat days around 45 000 (range 200, so ATR ≈ 200); every 20th day a pivot high (body top 45 200, High 45 400) and
  // a drop of more than 1·ATR within the next days: a resistance 45 200–45 400 with a reaction each time
  const htfCandles = {
    "1d": (limit: number) => makeCandles("1d", limit).map((k, i) => {
      const age = limit - 1 - i;
      const phase = (age + 15) % 20; // the newest pivot is 5 days old
      const ohlc = phase === 0 ? { o: 45_000, c: 45_200, h: 45_400, l: 44_950 }
        : phase === 19 ? { o: 45_200, c: 44_700, h: 45_250, l: 44_650 }
          : { o: 45_000, c: 45_000, h: 45_100, l: 44_900 };
      return { ...k, ...ohlc };
    }),
  };
  await mockBackend(page, { settings: { htfLevels: "1d" }, htfCandles });
  await page.goto("/");
  await expect(chart(page)).toHaveAttribute("data-key", "BTCUSDT|5m");
  await expect.poll(async () => (await chart(page).getAttribute("data-htf-zones")) ?? "").toMatch(/R/);
  const zones = ((await chart(page).getAttribute("data-htf-zones")) ?? "").split(" ").map((z) => {
    const [band, role, strength] = z.split(":");
    const [lo, hi] = band.split("-").map(Number);
    return { lo, hi, role, strength: Number(strength) };
  });
  const r = zones.find((z) => z.role === "R")!;
  expect(r.lo).toBeGreaterThanOrEqual(45_150);
  expect(r.hi).toBeLessThanOrEqual(45_450);
  // 3 reactions (capped) = 6, a recent one +1, plus any confluence
  expect(r.strength).toBeGreaterThanOrEqual(7);

  await page.getByTestId("htf-levels-off").click();
  await expect(chart(page)).toHaveAttribute("data-htf-zones", "");
});
