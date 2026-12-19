import type { TF } from "@/lib/types";

// PRD §4: the only hotkey table; `1` / `2` / `3` / `4` — 1m / 5m / 15m / 1h
const TF_KEYS: Record<string, TF> = { "1": "1m", "2": "5m", "3": "15m", "4": "1h" };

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

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}
