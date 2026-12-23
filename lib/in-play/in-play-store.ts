import type { InPlayEvent } from "./events";

/** The browser's copy of «Монеты в игре»: every `inPlay` event (and the one in `snapshot`) replaces the list. */
export class InPlayStore {
  private current: InPlayEvent | null = null;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (): InPlayEvent | null => this.current;

  apply(event: InPlayEvent | null): void {
    this.current = event;
    for (const listener of this.listeners) listener();
  }
}
