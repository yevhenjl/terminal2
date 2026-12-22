import { backoffDelayMs } from "@/lib/ws/ws-manager";
import { fetchTickSize } from "./api-client";

/**
 * Loads the tickSize of a symbol and asks again with backoff while it cannot be had: the price axis, the heatmap and the
 * Hint H19 wait for it as long as the symbol is shown. Returns the stop; nothing is reported after it.
 */
export function loadTickSize(symbol: string, onLoaded: (tickSize: string) => void): () => void {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const load = async (attempt: number) => {
    let tickSize: string | null;
    try {
      tickSize = await fetchTickSize(symbol, controller.signal);
      if (tickSize === null) throw new Error(`${symbol} is not in the symbol universe`);
    } catch (error) {
      if (controller.signal.aborted) return;
      console.warn(`tickSize of ${symbol} unavailable:`, error);
      timer = setTimeout(() => void load(attempt + 1), backoffDelayMs(attempt));
      return;
    }
    if (!controller.signal.aborted) onLoaded(tickSize);
  };
  void load(0);
  return () => {
    controller.abort();
    if (timer) clearTimeout(timer);
  };
}
