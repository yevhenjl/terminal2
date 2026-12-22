// How long the chart takes to appear (PRD §15: first paint of the chart ≤ 1.5 s): opens the terminal several times in a
// browser with an empty cache and takes the time from the navigation to the first frame with candles.
//
//   bun run build && bun run start      (a dev server compiles on demand and says nothing about the build)
//   bun run paint                       10 openings of http://localhost:3000, 1440×900
//   bun run paint --runs 20 --url http://localhost:3001
//   bun run paint --cpu 4 --klines-delay 500     a slower processor and a slower exchange, to compare two builds
//
// Uses the installed Google Chrome; set PW_BUNDLED_CHROMIUM=1 for Playwright's own Chromium.

import { parseArgs } from "node:util";
import { chromium, type Browser } from "@playwright/test";
import { DOWN_COLOR, UP_COLOR } from "../lib/chart/price-line";

const TARGET_MS = 1500;
const TIMEOUT_MS = 30_000;

const { values } = parseArgs({
  options: {
    url: { type: "string", default: "http://localhost:3000" },
    runs: { type: "string", default: "10" },
    cpu: { type: "string", default: "1" },
    "klines-delay": { type: "string", default: "0" },
  },
});

interface Opening {
  /** First contentful paint: the page's frame, still without candles. */
  fcp: number;
  /** When the request of the chart's candles left, and when its answer was in. */
  klinesStart: number;
  klinesEnd: number;
  /** First frame with candles on the chart. */
  chart: number;
}

async function open(browser: Browser, url: string, cpu: number, delayMs: number): Promise<Opening> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } }); // a new context has an empty cache
  try {
    const page = await context.newPage();
    if (cpu > 1) await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: cpu });
    if (delayMs > 0) {
      await page.route("**/api/klines*", async (route) => {
        await new Promise((r) => setTimeout(r, delayMs));
        await route.continue();
      });
    }
    await page.addInitScript((colors) => {
      const rgb = colors.map((hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)));
      // candles really are on the canvas: their data may be set a frame before they are drawn
      const drawn = (chart: HTMLElement) => [...chart.querySelectorAll("canvas")].some((canvas) => {
        if (canvas.width < 600 || canvas.height < 200) return false;
        // a strip in the middle: with 150 candles on the screen some of them cross it
        const strip = canvas.getContext("2d")!.getImageData(Math.round(canvas.width / 2), 0, 60, canvas.height).data;
        for (let i = 0; i < strip.length; i += 4) {
          if (rgb.some(([r, g, b]) => strip[i] === r && strip[i + 1] === g && strip[i + 2] === b)) return true;
        }
        return false;
      });
      const look = () => {
        const chart = document.querySelector<HTMLElement>('[data-testid="candle-chart"]');
        if (chart && Number(chart.dataset.bars ?? 0) > 0) {
          // a message is handled right after this frame, a next frame could wait behind other work
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = () => {
            const at = performance.now();
            if (drawn(chart)) performance.mark("chart-painted", { startTime: at });
            else requestAnimationFrame(look);
          };
          port2.postMessage(null);
        } else requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }, [UP_COLOR, DOWN_COLOR]);
    await page.goto(url, { waitUntil: "commit" });
    await page.waitForFunction(() => performance.getEntriesByName("chart-painted").length > 0, null, { timeout: TIMEOUT_MS });
    return await page.evaluate(() => {
      // the chart's own request is the one for its 1000 candles; the levels and the context strip ask for fewer
      const klines = (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
        .find((r) => r.name.includes("/api/klines") && r.name.includes("limit=1000"));
      return {
        fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0,
        klinesStart: klines?.startTime ?? 0,
        klinesEnd: klines?.responseEnd ?? 0,
        chart: performance.getEntriesByName("chart-painted")[0].startTime,
      };
    });
  } finally {
    await context.close();
  }
}

const median = (list: number[]): number => {
  const sorted = [...list].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

async function main(): Promise<void> {
  const runs = Math.max(1, Number(values.runs));
  const browser = await chromium.launch(process.env.PW_BUNDLED_CHROMIUM ? {} : { channel: "chrome" });
  const openings: Opening[] = [];
  try {
    for (let i = 0; i < runs; i++) {
      const o = await open(browser, values.url, Number(values.cpu), Number(values["klines-delay"]));
      openings.push(o);
      console.log(`${i + 1}: chart ${Math.round(o.chart)} ms (page ${Math.round(o.fcp)}, candles asked ${Math.round(o.klinesStart)}, received ${Math.round(o.klinesEnd)})`);
    }
  } finally {
    await browser.close();
  }
  const of = (key: keyof Opening) => Math.round(median(openings.map((o) => o[key])));
  const within = openings.filter((o) => o.chart <= TARGET_MS).length;
  console.log(`median: chart ${of("chart")} ms (page ${of("fcp")}, candles asked ${of("klinesStart")}, received ${of("klinesEnd")}); ${within} of ${runs} within ${TARGET_MS} ms`);
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
