import type { Hint } from "@/lib/types";

/** The page's `hint` events from `/api/stream`. */
export class HintHub {
  private readonly listeners = new Set<(hint: Hint) => void>();

  subscribe(listener: (hint: Hint) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  push(hints: readonly Hint[]): void {
    for (const hint of hints) for (const listener of this.listeners) listener(hint);
  }
}
