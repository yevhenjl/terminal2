import { expect, test } from "@playwright/test";

test("terminal opens in the dark theme with its own name", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Scalp Terminal");
  await expect(page.getByRole("heading", { level: 1, name: "Scalp Terminal" })).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await expect(page.getByText(/tradingview/i)).toHaveCount(0);
});
