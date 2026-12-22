import type { Hint } from "@/lib/types";

export interface HintListener {
  onHint: (hint: Hint) => void;
  /** The condition of a critical rule Hint is over, or can no longer be followed. */
  onEnded: (id: string) => void;
}

/** The page's `hint` events from `/api/stream`. */
export class HintHub {
  private readonly listeners = new Set<HintListener>();
  /** Critical rule Hints whose end the server still has to report. */
  private readonly open = new Set<string>();

  subscribe(listener: HintListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  push(hints: readonly Hint[], ended: readonly string[] = []): void {
    this.end(ended);
    for (const hint of hints) {
      // a derived Hint ends with its Signal instead (`HintCenter.syncSignals`)
      if (hint.severity === "critical" && hint.eventId === undefined) this.open.add(hint.id);
      for (const listener of this.listeners) listener.onHint(hint);
    }
  }

  /** The stream broke: an end may be missed, and a critical card must not outlive its condition. */
  disconnected(): void {
    this.end([...this.open]);
  }

  private end(ids: readonly string[]): void {
    for (const id of ids) {
      this.open.delete(id);
      for (const listener of this.listeners) listener.onEnded(id);
    }
  }
}
