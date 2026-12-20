import type { RatingEvent } from "./events";

const EMPTY: RatingEvent = { ts: 0, rows: [], scores: {}, betas: {}, warmup: { ready: 0, total: 0 }, calibrated: false, gaps: [] };

/**
 * The browser's copy of «Топ для скальпа» (PRD §10.6): each `rating` event (and the one in `snapshot`) replaces the
 * whole list. Shaped for `useSyncExternalStore`, like the other stores of the stream.
 */
export class RatingStore {
  private current: RatingEvent = EMPTY;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (): RatingEvent => this.current;

  apply(event: RatingEvent | null): void {
    this.current = event ?? EMPTY;
    for (const listener of this.listeners) listener();
  }
}
