import type { Page } from "@playwright/test";
import type { TF } from "../../lib/types";

/** The top-bar button that shows the timeframe and opens the menu of them. */
export const currentTf = (page: Page) => page.getByTestId("tf-current");

/** Picks a timeframe in the top-bar menu with the mouse. */
export async function pickTf(page: Page, tf: TF): Promise<void> {
  await currentTf(page).click();
  await page.getByTestId(`tf-${tf}`).click();
}
