import { DEFAULTS } from "@/config/defaults";

let pageId: string | null = null;

/** This page's id in Focus reports: a second tab reports its own set instead of replacing this one. */
export function focusClientId(): string {
  pageId ??= typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `page-${Math.random().toString(36).slice(2)}`;
  return pageId;
}

/** `POST /api/focus`; a failure is only logged, the next refresh tries again. */
export async function postFocus(symbols: string[], clientId = focusClientId()): Promise<void> {
  try {
    const res = await fetch("/api/focus", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbols, clientId }),
      keepalive: true,
    });
    if (!res.ok) console.warn("focus: report refused", res.status);
  } catch (error) {
    console.warn("focus: report failed", String(error));
  }
}

/**
 * Reports `symbols` at once and then every `focus.refreshSec` (the server forgets a report after `focus.ttlSec`);
 * returns the stop function. A new symbol set means a new call: the old one is stopped by its caller.
 */
export function reportFocus(symbols: string[], post: (symbols: string[]) => Promise<void> = postFocus): () => void {
  void post(symbols);
  const timer = setInterval(() => void post(symbols), DEFAULTS.focus.refreshSec * 1000);
  return () => clearInterval(timer);
}
