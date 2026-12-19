export type Loaded<T, E> = { ok: true; value: T } | { ok: false; error: E };

/** One cached value with a time to live: concurrent callers share a single load, failures are never kept. */
export class TtlCache<T, E = Response> {
  private entry: { at: number; value: T } | null = null;
  private inFlight: Promise<Loaded<T, E>> | null = null;

  constructor(private readonly ttlMs: number) {}

  async get(load: () => Promise<Loaded<T, E>>): Promise<Loaded<T, E>> {
    if (this.entry && Date.now() - this.entry.at < this.ttlMs) return { ok: true, value: this.entry.value };
    this.inFlight ??= load()
      .then((result) => {
        if (result.ok) this.entry = { at: Date.now(), value: result.value };
        return result;
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }
}
