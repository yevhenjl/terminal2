/**
 * Local copy of the Binance USDⓈ-M order book (PRD §2 «Локальная книга заявок»): the diff stream
 * `<symbol>@depth@100ms` (or `@rpiDepth@500ms`, which also holds the RPI orders) is buffered from the subscription
 * on, the 1000-level REST snapshot is laid under it, and every later event must chain to the previous one (`pu` =
 * previous `u`); a break drops the book and the sync starts over from a new snapshot.
 *
 * A side is a `Map<price, qty>` keyed by the price parsed from Binance's decimal text, as for Bybit (DECISIONS
 * T19b). Quantities in events are absolute: `qty = 0` removes the level.
 */
import { setLevels, type BookSyncState, type RawLevel, type SnapshotFit, type SyncAction } from "./bybit-book";

/** Events kept while waiting for a snapshot: 60 s of the 100 ms stream. */
const MAX_BUFFER = 600;

export interface BinanceSnapshot { lastUpdateId: number; ts: number; bids: RawLevel[]; asks: RawLevel[] }

export interface BinanceDepthEvent { U: number; u: number; pu: number; ts: number; b: RawLevel[]; a: RawLevel[] }

export class BinanceBook {
  readonly bids = new Map<number, number>();
  readonly asks = new Map<number, number>();
  private stateValue: BookSyncState = "waiting";
  private u = 0;
  private buffer: BinanceDepthEvent[] = [];
  private pending: BinanceSnapshot | null = null;
  /** Lowest bid and highest ask of the snapshot: past them the book is unknown (PRD §6 «граница покрытия»). */
  private coverage: { bid: number | null; ask: number | null } = { bid: null, ask: null };
  private tsValue = 0;

  state(): BookSyncState {
    return this.stateValue;
  }

  /** `u` of the last applied event (the snapshot's `lastUpdateId` right after it is laid), 0 before. */
  updateId(): number {
    return this.u;
  }

  ts(): number {
    return this.tsValue;
  }

  coverageBounds(): { bid: number | null; ask: number | null } {
    return this.coverage;
  }

  /** True while waiting with at least one event in the buffer (a snapshot can be laid under it). */
  hasBuffered(): boolean {
    return this.stateValue === "waiting" && this.buffer.length > 0;
  }

  /**
   * How much of the room between the best price and the coverage edge is left, the smaller of the two sides: 1 right
   * after the snapshot, 0 when the best bid or ask has reached its edge (the levels past it are unknown). 1 when not live.
   */
  edgeRoom(): number {
    if (this.stateValue !== "live" || !this.layBest) return 1;
    const best = this.best();
    const room = (now: number | null, at: number | null, edge: number | null) =>
      now === null || at === null || edge === null || at === edge ? 1 : (now - edge) / (at - edge);
    return Math.min(room(best.bid, this.layBest.bid, this.coverage.bid), room(best.ask, this.layBest.ask, this.coverage.ask));
  }

  /** Best bid and ask of the snapshot the book was laid from. */
  private layBest: { bid: number | null; ask: number | null } | null = null;

  /** Back to buffering: a reconnect, a hidden tab that came back, or a break in the chain. */
  reset(): void {
    this.stateValue = "waiting";
    this.u = 0;
    this.buffer = [];
    this.pending = null;
    this.bids.clear();
    this.asks.clear();
    this.coverage = { bid: null, ask: null };
    this.layBest = null;
    this.tsValue = 0;
  }

  /** One stream event (step 5 of the algorithm). `fetchSnapshot`: the owner must load a new snapshot. */
  onEvent(event: BinanceDepthEvent): SyncAction {
    if (this.stateValue === "live") {
      if (event.u <= this.u) return "none";
      if (event.pu !== this.u) {
        // a missed event: the book can no longer be trusted, start over from step 2
        this.reset();
        this.buffer.push(event);
        return "fetchSnapshot";
      }
      this.apply(event);
      return "none";
    }
    const last = this.buffer.at(-1);
    if (last && event.u <= last.u) return "none";
    // a break inside the buffer: what came before it can never be bridged
    if (last && event.pu !== last.u) this.buffer = [];
    this.buffer.push(event);
    if (this.buffer.length > MAX_BUFFER) this.buffer.splice(0, this.buffer.length - MAX_BUFFER);
    return "none";
  }

  /**
   * A REST snapshot (step 2). `live`: laid under the buffer and caught up. `stale`: the stream has already moved past
   * it (no buffered event satisfies `U ≤ lastUpdateId ≤ u`), load another. `early`: newer than everything buffered;
   * kept until the stream reaches it.
   */
  onSnapshot(snapshot: BinanceSnapshot): SnapshotFit {
    if (this.stateValue === "live") return "live";
    this.pending = snapshot;
    const fit = this.tryPending();
    return fit === "none" ? "stale" : fit;
  }

  /** Tries the kept snapshot against the buffer: call after every event while not live. `none`: nothing kept. */
  tryPending(): SnapshotFit | "none" {
    const snapshot = this.pending;
    if (!snapshot || this.stateValue === "live") return "none";
    const id = snapshot.lastUpdateId;
    // step 3: events older than the snapshot are dropped
    while (this.buffer.length > 0 && this.buffer[0].u < id) this.buffer.shift();
    const first = this.buffer[0];
    if (!first) return "early";
    // step 4: the first applied event must straddle the snapshot
    if (first.U > id) {
      this.pending = null;
      return "stale";
    }
    this.lay(snapshot);
    return "live";
  }

  private lay(snapshot: BinanceSnapshot): void {
    this.pending = null;
    this.bids.clear();
    this.asks.clear();
    setLevels(this.bids, snapshot.bids);
    setLevels(this.asks, snapshot.asks);
    this.coverage = {
      bid: snapshot.bids.length > 0 ? Number(snapshot.bids[snapshot.bids.length - 1][0]) : null,
      ask: snapshot.asks.length > 0 ? Number(snapshot.asks[snapshot.asks.length - 1][0]) : null,
    };
    this.layBest = {
      bid: snapshot.bids.length > 0 ? Number(snapshot.bids[0][0]) : null,
      ask: snapshot.asks.length > 0 ? Number(snapshot.asks[0][0]) : null,
    };
    this.tsValue = snapshot.ts;
    this.stateValue = "live";
    const buffered = this.buffer;
    this.buffer = [];
    // the buffer is one unbroken chain (onEvent clears it at a break), so the events apply one after the other
    for (const event of buffered) this.apply(event);
  }

  private apply(event: BinanceDepthEvent): void {
    setLevels(this.bids, event.b);
    setLevels(this.asks, event.a);
    this.u = event.u;
    if (event.ts > this.tsValue) this.tsValue = event.ts;
  }

  best(): { bid: number | null; ask: number | null } {
    let bid: number | null = null;
    let ask: number | null = null;
    for (const p of this.bids.keys()) if (bid === null || p > bid) bid = p;
    for (const p of this.asks.keys()) if (ask === null || p < ask) ask = p;
    return { bid, ask };
  }
}
