import { defineConfig, devices } from "@playwright/test";

// E2E_PORT lets parallel checkouts run their own dev server
const PORT = Number(process.env.E2E_PORT ?? 3100);

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: "list",
  // The first request to a cold dev server compiles the page and its API routes; 5 s is not enough for that
  expect: { timeout: 15_000 },
  testIgnore: ["**/.claude/**"],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "on-first-retry",
  },
  // Playwright's bundled Chromium does not support macOS 13, so locally we drive the
  // installed Google Chrome; set PW_BUNDLED_CHROMIUM=1 (e.g. in CI/Docker) to use the bundled one.
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...(process.env.PW_BUNDLED_CHROMIUM ? {} : { channel: "chrome" }),
      },
    },
  ],
  // e2e runs on recorded fixtures only (PRD §0 step 3): FIXTURES=1 answers REST and the stream
  // from fixtures/recording.jsonl, and the server's REST and WS URLs point at a dead port as a tripwire
  // (the browser never opens a Binance socket in this mode; the tests that script one intercept it).
  // The server is never reused, because a plain dev server would silently hit the network.
  webServer: {
    command: `bun run dev --port ${PORT}`,
    // DB_PATH: the tests mock /api/settings; a throwaway database keeps a stray request off the developer's real one
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      DB_PATH: ":memory:",
      FIXTURES: "1",
      FIXTURES_SPEED: "20",
      BINANCE_REST: "http://127.0.0.1:9",
      BINANCE_MARGIN_TIERS: "http://127.0.0.1:9",
      BINANCE_WS: "ws://127.0.0.1:9", // the server's own sockets (the browser's default stays, for mocked tests)
      // Bybit stays off with FIXTURES=1; a dead port all the same, should that ever change
      BYBIT_REST: "http://127.0.0.1:9",
      BYBIT_WS: "ws://127.0.0.1:9",
      BINANCE_ARCHIVE: "http://127.0.0.1:9",
    },
  },
});
