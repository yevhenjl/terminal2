// View-only state (PRD §3): what the screen looked like, not what the trader configured.
// Settings that the server needs live in the server `settings` table instead.

export type PanelId = "settings" | "recommended";
const PANELS: readonly PanelId[] = ["settings", "recommended"];
const LAST_PANEL = "scalp.view.lastPanel";

/** The panel that was open when the trader last left, or null. */
export function readLastPanel(): PanelId | null {
  try {
    const stored = localStorage.getItem(LAST_PANEL);
    return PANELS.find((p) => p === stored) ?? null;
  } catch {
    return null; // storage blocked: the view just starts fresh
  }
}

export function writeLastPanel(panel: PanelId | null): void {
  try {
    if (panel) localStorage.setItem(LAST_PANEL, panel);
    else localStorage.removeItem(LAST_PANEL);
  } catch {
    // view state is best effort
  }
}

export type AssetTab = "all" | "favorites";
const ASSET_TAB = "scalp.view.assetTab";

/** The asset list tab («Все» / «Избранное») the trader last looked at. */
export function readAssetTab(): AssetTab {
  try {
    return localStorage.getItem(ASSET_TAB) === "favorites" ? "favorites" : "all";
  } catch {
    return "all";
  }
}

export function writeAssetTab(tab: AssetTab): void {
  try {
    localStorage.setItem(ASSET_TAB, tab);
  } catch {
    // view state is best effort
  }
}
