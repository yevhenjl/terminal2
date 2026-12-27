/** The browser's copy of a list the server sends whole: every event (and the one in `snapshot`) replaces it. */
export class LatestStore<T> {
  private current: T | null = null;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (): T | null => this.current;

  apply(event: T | null): void {
    this.current = event;
    for (const listener of this.listeners) listener();
  }
}
