import type { TF } from "@/lib/types";

// PRD §4: the only hotkey table; `1` / `2` / `3` / `4` / `5` — 1m / 5m / 15m / 1h / 4h
const TF_KEYS: Record<string, TF> = { "1": "1m", "2": "5m", "3": "15m", "4": "1h", "5": "4h" };

export interface HotkeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  /** The event came from an input, textarea, select or contenteditable element. */
  targetIsEditable: boolean;
}

/** The timeframe a key press selects, or null when it is not a timeframe hotkey. */
export function tfForHotkey(e: HotkeyEvent): TF | null {
  if (e.targetIsEditable || e.ctrlKey || e.metaKey || e.altKey) return null;
  return TF_KEYS[e.key] ?? null;
}

const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "range", "button", "submit", "reset", "color", "file"]);

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || ["TEXTAREA", "SELECT"].includes(target.tagName)) return true;
  // a checkbox, radio, slider or button takes no typed text: hotkeys work while it has the focus
  return target instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(target.type);
}
