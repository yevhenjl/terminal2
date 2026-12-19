import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { mockBackend } from "./support/backend";

// Real restarts: a second dev server on its own port, build folder and database file, stopped and
// started again between two page loads. Binance and the market data are still mocked.

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

async function startServer(port: number, dbPath: string, distDir: string, tsconfig: string): Promise<ChildProcess> {
  const child = spawn("bun", ["run", "dev", "--port", String(port)], {
    // FIXTURES=1 like Playwright's own server: this one must not reach Binance either
    env: {
      ...process.env, DB_PATH: dbPath, NEXT_DIST_DIR: distDir, NEXT_TSCONFIG: tsconfig,
      FIXTURES: "1", FIXTURES_SPEED: "20", BINANCE_REST: "http://127.0.0.1:9", BINANCE_WS: "ws://127.0.0.1:9",
    },
    stdio: "ignore",
    detached: true, // its own process group, so the whole tree can be stopped
  });
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`http://localhost:${port}/api/settings`)).ok) return child;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  stopServer(child);
  throw new Error("dev server did not start");
}

async function stopServer(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ }
  await Promise.race([exited, new Promise((r) => setTimeout(r, 10_000))]);
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
}

const symbol = (page: Page) => page.getByTestId("symbol");

test("symbol, timeframe, favorites and a gear setting survive a server restart", async ({ page }) => {
  test.setTimeout(300_000);
  const dir = mkdtempSync(join(tmpdir(), "terminal-e2e-"));
  const dbPath = join(dir, "terminal.db");
  const distDir = `.next-e2e-${process.pid}`;
  // `next dev` adds its build folder to the tsconfig it reads; give it a copy so the real file does not change
  // (a change would make Playwright's own dev server restart in the middle of the other tests)
  const tsconfig = `tsconfig.restart-${process.pid}.json`;
  copyFileSync("tsconfig.json", tsconfig);
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  let server = await startServer(port, dbPath, distDir, tsconfig);
  try {
    await mockBackend(page, { realSettings: true, assets: true });
    await page.goto(origin);
    await expect(symbol(page)).toHaveText("BTCUSDT");
    await expect(page.getByTestId("tf-5m")).toHaveAttribute("aria-pressed", "true");

    await page.getByTestId("tf-15m").click();
    await page.locator('[data-testid="asset-row"][data-symbol="ETHUSDT"]').click();
    await expect(symbol(page)).toHaveText("ETHUSDT");
    // Favorites in an order that is not the list's: ETH (active, by `S`), then BTC (by its star)
    await page.keyboard.press("s");
    await page.locator('[data-testid="asset-row"][data-symbol="BTCUSDT"]').getByTestId("favorite-star").click();

    await page.getByRole("button", { name: "Настройки" }).click();
    const risk = page.getByLabel("Риск на сделку, USDT");
    await risk.fill("42");
    await risk.press("Enter");
    await page.getByLabel("Фибоначчи: ориентация").selectOption("retracement");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-panel")).toHaveCount(0);

    // The page has seen no failure; make sure the server really holds the values before pulling it down
    await expect.poll(async () => {
      const s = await (await fetch(`${origin}/api/settings`)).json();
      return [s.lastSymbol, s.defaultTf, s.riskUsdt, s.fibOrientation, s.favorites];
    }).toEqual(["ETHUSDT", "15m", 42, "retracement", ["ETHUSDT", "BTCUSDT"]]);

    await stopServer(server);
    server = await startServer(port, dbPath, distDir, tsconfig);

    // A fresh load; the dev client may also reload the old page by itself when it sees the server come back
    await page.goto(origin);
    await expect(symbol(page)).toHaveText("ETHUSDT");
    await expect(page.getByTestId("tf-15m")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("tf-5m")).toHaveAttribute("aria-pressed", "false");
    await page.getByRole("tab", { name: /Избранное/ }).click();
    await expect.poll(() =>
      page.getByTestId("asset-row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.symbol)),
    ).toEqual(["ETHUSDT", "BTCUSDT"]);

    await page.getByRole("button", { name: "Настройки" }).click();
    await expect(page.getByLabel("Риск на сделку, USDT")).toHaveValue("42");
    await expect(page.getByLabel("Фибоначчи: ориентация")).toHaveValue("retracement");
  } finally {
    await stopServer(server);
    rmSync(dir, { recursive: true, force: true });
    rmSync(distDir, { recursive: true, force: true });
    rmSync(tsconfig, { force: true });
  }
});
