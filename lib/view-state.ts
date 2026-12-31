// View-only state (PRD §3): what the screen looked like, not what the trader configured.
// Settings that the server needs live in the server `settings` table instead.

import type { RaisedAt } from "@/lib/hints/engine";
import { TOP_ORDERS, type TopOrder } from "@/lib/rating/order";

export type PanelId = "settings" | "recommended" | "hints";
const PANELS: readonly PanelId[] = ["settings", "recommended", "hints"];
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

const TOP_ORDER = "scalp.view.topOrder";

/** The order of «Топ для скальпа» the trader last chose; move to costs until then. */
export function readTopOrder(): TopOrder {
  try {
    const stored = localStorage.getItem(TOP_ORDER);
    return TOP_ORDERS.find((o) => o === stored) ?? "move";
  } catch {
    return "move";
  }
}

export function writeTopOrder(order: TopOrder): void {
  try {
    localStorage.setItem(TOP_ORDER, order);
  } catch {
    // view state is best effort
  }
}

const TAPE_COLLAPSED = "scalp.view.tapeCollapsed";

/** Whether the big-trade tape at the bottom of the right column was collapsed (PRD §4). */
export function readTapeCollapsed(): boolean {
  try {
    return localStorage.getItem(TAPE_COLLAPSED) === "1";
  } catch {
    return false;
  }
}

export function writeTapeCollapsed(collapsed: boolean): void {
  try {
    if (collapsed) localStorage.setItem(TAPE_COLLAPSED, "1");
    else localStorage.removeItem(TAPE_COLLAPSED);
  } catch {
    // view state is best effort
  }
}

const HINTS_HIDDEN = "scalp.view.hintsHidden";

/** Whether the trader hid the hint cards with `H` (PRD §11.1); the bell shows it. */
export function readHintsHidden(): boolean {
  try {
    return localStorage.getItem(HINTS_HIDDEN) === "1";
  } catch {
    return false;
  }
}

export function writeHintsHidden(hidden: boolean): void {
  try {
    if (hidden) localStorage.setItem(HINTS_HIDDEN, "1");
    else localStorage.removeItem(HINTS_HIDDEN);
  } catch {
    // view state is best effort
  }
}

const HINTS_RAISED = "scalp.view.hintsRaised";

/** When the page's own Hints last came. Of this tab only: a new one shows no cards yet, so it may repeat them. */
export function readHintsRaised(): RaisedAt[] {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(HINTS_RAISED) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return (stored as Partial<RaisedAt>[]).filter((r): r is RaisedAt =>
      typeof r?.key === "string" && typeof r.level === "string" && typeof r.at === "number");
  } catch {
    return [];
  }
}

export function writeHintsRaised(raised: readonly RaisedAt[]): void {
  try {
    sessionStorage.setItem(HINTS_RAISED, JSON.stringify(raised));
  } catch {
    // view state is best effort
  }
}

const ALERTS_SEEN = "scalp.view.alertsSeen";

/**
 * The last Price Alert firing this browser was told of: later ones are shown when the page opens. One price frame fires
 * several at the same exchange time, so `ids` names the ones of that `ts` that were told.
 */
export interface AlertsSeen { ts: number; ids: string[] }

export function readAlertsSeen(): AlertsSeen {
  try {
    const { ts, ids } = JSON.parse(localStorage.getItem(ALERTS_SEEN) ?? "{}") as Partial<AlertsSeen>;
    return { ts: Number(ts) || 0, ids: Array.isArray(ids) ? ids : [] };
  } catch {
    return { ts: 0, ids: [] };
  }
}

export function writeAlertsSeen(seen: AlertsSeen): void {
  try {
    localStorage.setItem(ALERTS_SEEN, JSON.stringify(seen));
  } catch {
    // view state is best effort
  }
}
