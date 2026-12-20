/**
 * Local copy of Bybit's full order book (`orderbook.full.{symbol}` + `/v5/market/full_orderbook`, PRD §2, §6),
 * kept by Bybit's own synchronisation procedure: the stream sends deltas only, so deltas are buffered from the
 * subscription on, the REST snapshot is laid under them, and every later delta must carry `u` = previous `u` + 1.
 *
 * One side is a `Map<price, qty>` in Bybit's own price and quantity units. The key is the price parsed from
 * Bybit's decimal text: the same text always parses to the same number, so a level is found again exactly
 * (DECISIONS: this stands in for «price in ticks», which would need Bybit's tickSize for every contract).
 */

/** Deltas kept while waiting for a snapshot: 60 s of the 200 ms stream. */
const MAX_BUFFER = 300;

/** `[price, size]` as Bybit sends them. */
export type RawLevel = [string, string];

export interface BybitSnapshot { u: number; seq: number; ts: number; b: RawLevel[]; a: RawLevel[] }

export interface BybitDelta { u: number; seq: number; ts: number; b: RawLevel[]; a: RawLevel[] }

/** `waiting`: deltas are being buffered and no snapshot fits them yet. `live`: the book is the exchange's book. */
export type BookSyncState = "waiting" | "live";

/** What the owner has to do after a message. */
export type SyncAction = "none" | "fetchSnapshot";

export type SnapshotFit = "live" | "stale" | "early";

/**
 * Bybit's update procedure (docs «Full Orderbook»): a delta with `u` at or below the book's is old and ignored; one
 * with `u` above `book.u + 1` means a missed message, so the book is dropped and the sync starts over; `u` = 1 is a
 * restart of Bybit's service (or a tick-size change, a delisting) and starts it over as well. A delta whose `seq`
 * went down is discarded while buffering.
 */
export class BybitBook {
  readonly bids = new Map<number, number>();
  readonly asks = new Map<number, number>();
  private stateValue: BookSyncState = "waiting";
  private u = 0;
  private buffer: BybitDelta[] = [];
  /** Lowest bid and highest ask of the snapshot, Bybit price: past them the book is unknown (PRD §6 «граница покрытия»). */
  private coverage: { bid: number | null; ask: number | null } = { bid: null, ask: null };
  /** Exchange time of the newest applied message, ms. */
  private tsValue = 0;

  state(): BookSyncState {
    return this.stateValue;
  }

  /** Update id of the book, 0 before a snapshot. */
  updateId(): number {
    return this.u;
  }

  ts(): number {
    return this.tsValue;
  }

  coverageBounds(): { bid: number | null; ask: number | null } {
    return this.coverage;
  }

  /** Back to buffering, e.g. after a reconnect: the deltas missed meanwhile cannot be recovered. */
  reset(): void {
    this.stateValue = "waiting";
    this.u = 0;
    this.buffer = [];
    this.pending = null;
    this.bids.clear();
    this.asks.clear();
    this.coverage = { bid: null, ask: null };
  }

  /** One stream delta. `fetchSnapshot`: the owner must (re)load the REST snapshot. */
  onDelta(delta: BybitDelta): SyncAction {
    if (delta.u === 1) {
      // Bybit's re-initialisation signal (service restart, tick-size change, delisting, auction): sync again. An
      // empty book comes back from REST as an empty snapshot and simply shows nothing
      this.reset();
      this.buffer.push(delta);
      return "fetchSnapshot";
    }
    if (this.stateValue === "live") {
      if (delta.u <= this.u) return "none";
      if (delta.u > this.u + 1) {
        this.reset();
        this.buffer.push(delta);
        return "fetchSnapshot";
      }
      this.apply(delta);
      return "none";
    }
    const last = this.buffer.at(-1);
    if (last && delta.seq < last.seq) return "none";
    // a hole inside the buffer: what came before it can never be bridged
    if (last && delta.u !== last.u + 1) this.buffer = [];
    this.buffer.push(delta);
    // no snapshot for a long time (Bybit REST down, WS up): keep only the newest deltas; a snapshot older than them
    // is then reported stale and asked again, as for any other hole
    if (this.buffer.length > MAX_BUFFER) this.buffer.splice(0, this.buffer.length - MAX_BUFFER);
    return "none";
  }

  /**
   * A REST snapshot. `live`: laid under the buffer and caught up. `stale`: older than the first buffered delta, load
   * another. `early`: newer than everything buffered; it is kept and `tryPending` lays it once the stream reaches it
   * (the stream lags the REST answer by up to a push period).
   */
  onSnapshot(snapshot: BybitSnapshot): SnapshotFit {
    if (this.stateValue === "live") return "live";
    this.pending = snapshot;
    const fit = this.tryPending();
    return fit === "none" ? "stale" : fit;
  }

  /** Tries the kept snapshot against the buffer: call after every delta while not live. `none`: nothing kept. */
  tryPending(): SnapshotFit | "none" {
    const snapshot = this.pending;
    if (!snapshot || this.stateValue === "live") return "none";
    const first = this.buffer[0];
    if (first && snapshot.u + 1 < first.u) {
      this.pending = null;
      return "stale";
    }
    const last = this.buffer.at(-1);
    if (!last || last.u < snapshot.u) return "early";
    this.lay(snapshot);
    return "live";
  }

  /** A snapshot waiting for the stream to reach its `u`. */
  private pending: BybitSnapshot | null = null;

  private lay(snapshot: BybitSnapshot): void {
    this.pending = null;
    this.bids.clear();
    this.asks.clear();
    setLevels(this.bids, snapshot.b);
    setLevels(this.asks, snapshot.a);
    this.coverage = {
      bid: snapshot.b.length > 0 ? Number(snapshot.b[snapshot.b.length - 1][0]) : null,
      ask: snapshot.a.length > 0 ? Number(snapshot.a[snapshot.a.length - 1][0]) : null,
    };
    this.u = snapshot.u;
    this.tsValue = snapshot.ts;
    this.stateValue = "live";
    const buffered = this.buffer;
    this.buffer = [];
    for (const delta of buffered) if (delta.u > this.u) this.apply(delta);
  }

  private apply(delta: BybitDelta): void {
    setLevels(this.bids, delta.b);
    setLevels(this.asks, delta.a);
    this.u = delta.u;
    this.tsValue = delta.ts;
  }

  /** Best bid and ask, Bybit price; null on an empty side. */
  best(): { bid: number | null; ask: number | null } {
    let bid: number | null = null;
    let ask: number | null = null;
    for (const p of this.bids.keys()) if (bid === null || p > bid) bid = p;
    for (const p of this.asks.keys()) if (ask === null || p < ask) ask = p;
    return { bid, ask };
  }
}

export function setLevels(side: Map<number, number>, levels: RawLevel[]): void {
  for (const [price, size] of levels) {
    const p = Number(price);
    const q = Number(size);
    if (!Number.isFinite(p) || !Number.isFinite(q)) continue;
    if (q === 0) side.delete(p);
    else side.set(p, q);
  }
}
