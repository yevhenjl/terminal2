import { DEFAULTS } from "@/config/defaults";
import type { BookSource } from "@/lib/types";
import { aggregateBooks, binStep, type Aggregated, type BookInput } from "./bins";
import type { BinanceBookEngine } from "./binance-engine";
import type { BookStatus, BookView, BybitBookEngine } from "./book-engine";

export type BookExchange = "bybit" | "binance";

export interface BookOptions {
  /** The trader's choice in the strip header (setting `bookSource`). */
  source: BookSource;
  /** Setting «Показывать RPI»: the Binance RPI layer. */
  rpi: boolean;
}

export interface BookFrame extends Aggregated {
  symbol: string;
  /** `live` when every book of the source is live; otherwise the state of the first one that is not. */
  status: BookStatus;
  /** What the strip shows: `sum` falls back to Binance for a symbol that is not on Bybit (PRD §6). */
  source: BookSource;
  /** Each book of the source with its own state; the bins hold only the live ones. */
  exchanges: { exchange: BookExchange; status: BookStatus }[];
  step: number;
  /** Per exchange, the snapshot's lowest bid and highest ask in chart units: past them that book is unknown (dashed). */
  coverage: { exchange: BookExchange; bid: number | null; ask: number | null }[];
  /** True when the bins carry the RPI layer. */
  rpi: boolean;
  /** Exchange time of the newest book, ms; 0 before the first snapshot. */
  ts: number;
}

/**
 * The Book Source of PRD §6 over the two exchange engines: Bybit, Binance or «Сумма» (both summed in USDT per bin).
 * Only the engines the source needs are open. `sum` is the default; while Bybit says the symbol is absent there,
 * the strip shows Binance alone.
 */
export class OrderBook {
  private symbol = "";
  private options: BookOptions = { source: DEFAULTS.book.source, rpi: false };

  constructor(private readonly bybit: BybitBookEngine, private readonly binance: BinanceBookEngine) {}

  open(symbol: string, options: BookOptions = this.options): void {
    if (symbol !== this.symbol) {
      this.bybit.close();
      this.binance.close();
    }
    this.symbol = symbol;
    this.configure(options);
  }

  configure(options: BookOptions): void {
    this.options = options;
    if (!this.symbol) return;
    const { source } = options;
    this.binance.setRpi(options.rpi);
    if (source === "bybit") this.binance.close();
    else this.binance.open(this.symbol);
    if (source === "binance") this.bybit.close();
    else this.bybit.open(this.symbol);
  }

  /** PRD §15: back from a hidden tab, every open book is rebuilt from a fresh snapshot. */
  rebuild(): void {
    if (!this.symbol) return;
    if (this.options.source !== "binance") this.bybit.rebuild();
    if (this.options.source !== "bybit") this.binance.rebuild();
  }

  close(): void {
    this.symbol = "";
    this.bybit.close();
    this.binance.close();
  }

  /** Status of the book the strip shows (for the status messages between frames). */
  status(): BookStatus {
    return combined(this.exchanges().map((e) => e.status));
  }

  /** The source the strip shows now. */
  effectiveSource(): BookSource {
    const { source } = this.options;
    return source === "sum" && this.bybit.status() === "absent" ? "binance" : source;
  }

  private exchanges(): { exchange: BookExchange; status: BookStatus }[] {
    const source = this.effectiveSource();
    const list: { exchange: BookExchange; status: BookStatus }[] = [];
    if (source !== "binance") list.push({ exchange: "bybit", status: this.bybit.status() });
    if (source !== "bybit") list.push({ exchange: "binance", status: this.binance.status() });
    return list;
  }

  frame(view: BookView): BookFrame {
    const step = binStep(view.from, view.to, view.heightPx, DEFAULTS.book.strip.binPx, view.tickSize);
    const source = this.effectiveSource();
    const exchanges = this.exchanges();
    const inputs: BookInput[] = [];
    const coverage: BookFrame["coverage"] = [];
    let ts = 0;
    let rpi = false;
    for (const { exchange } of exchanges) {
      if (exchange === "bybit") {
        const live = this.bybit.liveBook();
        if (!live) continue;
        inputs.push({ sides: live.book, priceDiv: live.priceDiv });
        const cov = live.book.coverageBounds();
        coverage.push({ exchange, bid: cov.bid === null ? null : cov.bid / live.priceDiv, ask: cov.ask === null ? null : cov.ask / live.priceDiv });
        ts = Math.max(ts, live.book.ts());
      } else {
        const book = this.binance.book("depth");
        if (!book) continue;
        const cov = book.coverageBounds();
        const rpiBook = this.options.rpi ? this.binance.book("rpi") : null;
        rpi ||= rpiBook !== null;
        // the diff stream also moves levels past the 1000 of the snapshot: alone they would read as a sparse book there
        inputs.push({ sides: book, priceDiv: 1, clip: cov, ...(rpiBook && { rpi: { sides: rpiBook, clip: rpiBook.coverageBounds() } }) });
        coverage.push({ exchange, bid: cov.bid, ask: cov.ask });
        ts = Math.max(ts, book.ts());
      }
    }
    const { bins, maxUsdt } = aggregateBooks(inputs, { from: view.from, to: view.to, step });
    return {
      symbol: this.symbol, status: combined(exchanges.map((e) => e.status)), source, exchanges, step, bins, maxUsdt, coverage, rpi, ts,
    };
  }
}

/** `live` when all are; else the first that is not (an empty list is `idle`). */
function combined(statuses: BookStatus[]): BookStatus {
  return statuses.find((s) => s !== "live") ?? (statuses.length > 0 ? "live" : "idle");
}
