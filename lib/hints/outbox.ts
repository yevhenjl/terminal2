import { DEFAULTS } from "@/config/defaults";
import type { Hint } from "@/lib/types";

const CFG = DEFAULTS.hints;

async function postHints(hints: Hint[]): Promise<void> {
  const res = await fetch("/api/hints", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hints }),
  });
  // a refused batch would be refused again: only what may pass later is worth another try
  if (res.status >= 400 && res.status < 500) console.warn("hints: refused by the server", res.status);
  else if (!res.ok) throw new Error(`hints request failed: ${res.status}`);
}

/**
 * Sends the browser's own Hints to the server's `hints` table. H16 is raised exactly when the network may be gone, so
 * what could not be sent waits and is tried again; the server ignores a Hint it already has.
 */
export class HintOutbox {
  private queue: Hint[] = [];
  private sending = false;
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly post: (hints: Hint[]) => Promise<void> = postHints) {}

  add(hints: readonly Hint[]): void {
    this.queue = [...this.queue, ...hints].slice(-CFG.saveQueueMax);
    void this.flush();
  }

  private async flush(): Promise<void> {
    if (this.sending || this.retry) return;
    this.sending = true;
    try {
      while (this.queue.length > 0) {
        const batch = this.queue.slice(0, CFG.saveBatchMax);
        await this.post(batch);
        this.queue = this.queue.filter((h) => !batch.includes(h));
      }
    } catch {
      this.retry = setTimeout(() => {
        this.retry = null;
        void this.flush();
      }, CFG.saveRetrySec * 1000);
    } finally {
      this.sending = false;
    }
  }
}
