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
 * Reports `symbols` at once, then every `focus.refreshSec` and whenever the tab becomes visible again (the server
 * forgets a report after `focus.ttlSec`; a hidden tab's timers may be throttled to once a minute); returns the
 * stop function. A new symbol set means a new call: the old one is stopped by its caller.
 */
export function reportFocus(symbols: string[], post: (symbols: string[]) => Promise<void> = postFocus): () => void {
  void post(symbols);
  const timer = setInterval(() => void post(symbols), DEFAULTS.focus.refreshSec * 1000);
  const onVisible = () => {
    if (document.visibilityState === "visible") void post(symbols);
  };
  const hasDocument = typeof document !== "undefined";
  if (hasDocument) document.addEventListener("visibilitychange", onVisible);
  return () => {
    clearInterval(timer);
    if (hasDocument) document.removeEventListener("visibilitychange", onVisible);
  };
}
