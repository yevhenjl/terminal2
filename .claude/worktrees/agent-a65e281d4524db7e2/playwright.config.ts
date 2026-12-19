import { defineConfig, devices } from "@playwright/test";

// E2E_PORT lets parallel checkouts run their own dev server
const PORT = Number(process.env.E2E_PORT ?? 3100);

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: "list",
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
  webServer: {
    command: `bun run dev --port ${PORT}`,
    // The tests mock /api/settings; a throwaway database keeps a stray request off the developer's real one
    env: { DB_PATH: ":memory:" },
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
