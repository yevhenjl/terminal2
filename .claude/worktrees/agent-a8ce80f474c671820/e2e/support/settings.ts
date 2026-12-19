import type { Page } from "@playwright/test";
import { defaultSettings } from "../../lib/settings/schema";
import type { Settings } from "../../lib/types";

/**
 * Stands in for `/api/settings` with the page's own memory, so a test that switches the timeframe never
 * writes to the dev server's shared database (parallel tests would restore each other's choices).
 * Returns the PUT bodies the page sent.
 */
export async function mockSettings(page: Page, initial: Partial<Settings> = {}): Promise<Partial<Settings>[]> {
  let stored: Settings = { ...defaultSettings(), ...initial };
  const puts: Partial<Settings>[] = [];
  await page.route("**/api/settings", async (route) => {
    if (route.request().method() === "PUT") {
      const patch = JSON.parse(route.request().postData() ?? "{}") as Partial<Settings>;
      puts.push(patch);
      stored = { ...stored, ...patch };
    }
    await route.fulfill({ json: stored });
  });
  return puts;
}
