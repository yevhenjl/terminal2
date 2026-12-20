import type { BookBin } from "@/lib/types";

/** Width scale of the strip's bars (PRD §6, setting «линейная / корень / логарифм»). */
export type BookScale = "linear" | "sqrt" | "log";

const NICE = [1, 2, 2.5, 5, 10];

/** `nice(x)` of PRD §6: the nearest (by ratio) of {1; 2; 2.5; 5} × 10^k. */
export function niceStep(x: number): number {
  if (!(x > 0) || !Number.isFinite(x)) throw new Error(`niceStep needs a positive number, got ${x}`);
  const k = Math.floor(Math.log10(x));
  const decade = 10 ** k;
  let best = NICE[0] * decade;
  for (const m of NICE) {
    const c = m * decade;
    if (Math.abs(Math.log(c / x)) < Math.abs(Math.log(best / x))) best = c;
  }
  // 2.5 × 10⁻³ is 0.0025000000000000005 in floating point: keep the decimal value
  return Number(best.toPrecision(12));
}

function decimals(tickSize: string): number {
  const dot = tickSize.indexOf(".");
  return dot < 0 ? 0 : tickSize.length - dot - 1;
}

/**
 * Bin step Δ of PRD §6: `nice((P_max − P_min) / (H_px / binPx))`, rounded up to a whole number of ticks, so at
 * any zoom one bin is about `binPx` (4) px high. `tickSize` is the chart symbol's, as decimal text.
 */
export function binStep(priceFrom: number, priceTo: number, heightPx: number, binPx: number, tickSize: string): number {
  const range = Math.abs(priceTo - priceFrom);
  const tick = Number(tickSize);
  const raw = range > 0 && heightPx > 0 ? niceStep(range / Math.max(1, heightPx / binPx)) : tick;
  const ticks = Math.max(1, Math.ceil(raw / tick - 1e-9));
  return Number((ticks * tick).toFixed(decimals(tickSize)));
}

/** Bin index b(p) = ⌊p / Δ⌋, safe against p / Δ landing a hair under a whole number. */
export function binIndex(price: number, step: number): number {
  return Math.floor(price / step + 1e-7);
}

export interface BookSides {
  bids: ReadonlyMap<number, number>;
  asks: ReadonlyMap<number, number>;
}

export interface AggregateOptions {
  /** Visible price range of the chart (chart units: the Binance symbol's price). */
  from: number;
  to: number;
  step: number;
  /**
   * Book price ÷ this = chart price. Bybit quotes SHIB where Binance quotes 1000SHIB: the mapping's
   * `qtyMultiplier` (Bybit quantity × it = Binance quantity), so prices divide by it. 1 for the same contract.
   */
  priceDiv: number;
}

export interface Aggregated {
  /** Non-empty bins inside the range, lowest price first. */
  bins: BookBin[];
  /** Largest bid or ask sum of those bins (N_max), 0 when there are none. */
  maxUsdt: number;
}

/** Book price ÷ `priceDiv` = chart price; `clip`: the snapshot's coverage bounds (book price), levels past them are left out. */
export interface BookInput {
  sides: BookSides;
  priceDiv: number;
  clip?: { bid: number | null; ask: number | null };
  /**
   * Binance's book with the RPI orders (`@rpiDepth`, PRD §2): what it holds above `sides` at a level is the RPI layer,
   * summed into `rpiBidUsdt` / `rpiAskUsdt` (never below 0: the two books update at different rates).
   */
  rpi?: { sides: BookSides; clip?: { bid: number | null; ask: number | null } };
}

/**
 * Sums the book into bins (PRD §6): `N_b = Σ p_i·q_i` over the levels whose chart price falls in bin b, USDT, bids
 * and asks apart. Only the bins of the visible range are returned; the USDT of a level is its own price × size
 * (the same in either exchange's units).
 */
export function aggregateBins(book: BookSides, opts: AggregateOptions): Aggregated {
  return aggregateBooks([{ sides: book, priceDiv: opts.priceDiv }], opts);
}

/**
 * Several books summed into the same bins (the «Сумма» Book Source, PRD §6: «стаканы суммируются в USDT по ценовым
 * корзинам»), each put on the chart's price scale by its own divisor.
 */
export function aggregateBooks(books: BookInput[], opts: { from: number; to: number; step: number }): Aggregated {
  const { step } = opts;
  const lo = binIndex(Math.min(opts.from, opts.to), step);
  const hi = binIndex(Math.max(opts.from, opts.to), step);
  type Sum = { bid: number; ask: number; rpiBid: number; rpiAsk: number };
  const sums = new Map<number, Sum>();
  const at = (b: number): Sum => {
    let sum = sums.get(b);
    if (!sum) sums.set(b, (sum = { bid: 0, ask: 0, rpiBid: 0, rpiAsk: 0 }));
    return sum;
  };
  const inside = (price: number, isBid: boolean, clip?: { bid: number | null; ask: number | null }) =>
    !clip || (isBid ? clip.bid === null || price >= clip.bid : clip.ask === null || price <= clip.ask);
  let withRpi = false;
  for (const input of books) {
    const add = (side: ReadonlyMap<number, number>, isBid: boolean) => {
      for (const [price, qty] of side) {
        if (!inside(price, isBid, input.clip)) continue;
        const b = binIndex(price / input.priceDiv, step);
        if (b < lo || b > hi) continue;
        const sum = at(b);
        if (isBid) sum.bid += price * qty;
        else sum.ask += price * qty;
      }
    };
    add(input.sides.bids, true);
    add(input.sides.asks, false);
    const rpi = input.rpi;
    if (!rpi) continue;
    withRpi = true;
    const addRpi = (side: ReadonlyMap<number, number>, base: ReadonlyMap<number, number>, isBid: boolean) => {
      for (const [price, qty] of side) {
        const extra = qty - (base.get(price) ?? 0);
        if (!(extra > 0) || !inside(price, isBid, rpi.clip) || !inside(price, isBid, input.clip)) continue;
        const b = binIndex(price / input.priceDiv, step);
        if (b < lo || b > hi) continue;
        const sum = at(b);
        if (isBid) sum.rpiBid += price * extra;
        else sum.rpiAsk += price * extra;
      }
    };
    addRpi(rpi.sides.bids, input.sides.bids, true);
    addRpi(rpi.sides.asks, input.sides.asks, false);
  }
  const bins: BookBin[] = [];
  let maxUsdt = 0;
  for (const b of [...sums.keys()].sort((x, y) => x - y)) {
    const { bid, ask, rpiBid, rpiAsk } = sums.get(b)!;
    bins.push({
      from: roundStep(b * step, step), to: roundStep((b + 1) * step, step), bidUsdt: bid, askUsdt: ask, isWall: false,
      ...(withRpi && { rpiUsdt: rpiBid + rpiAsk, rpiBidUsdt: rpiBid, rpiAskUsdt: rpiAsk }),
    });
    maxUsdt = Math.max(maxUsdt, bid, ask);
  }
  return { bins, maxUsdt };
}

/** Bin edges as clean decimals (`b·Δ` in floating point can end in …0000001). */
function roundStep(value: number, step: number): number {
  const d = Math.max(0, -Math.floor(Math.log10(step)) + 3);
  return Number(value.toFixed(Math.min(d, 12)));
}

/**
 * Bar length as a share of the strip width (PRD §6): `sqrt(N_b / N_max)` by default, so one giant order does not
 * squash the rest; linear; or `log10(1 + 9·N_b / N_max)`, which lifts small bins even more and still gives 1 at N_max.
 */
export function barFraction(usdt: number, maxUsdt: number, scale: BookScale): number {
  if (!(maxUsdt > 0) || !(usdt > 0)) return 0;
  const x = Math.min(1, usdt / maxUsdt);
  return scale === "linear" ? x : scale === "sqrt" ? Math.sqrt(x) : Math.log10(1 + 9 * x);
}

/** `850K`, `1.2M` (PRD §6 sum labels). */
export function formatUsdt(usdt: number): string {
  const abs = Math.abs(usdt);
  if (abs >= 1e9) return `${trim(usdt / 1e9)}B`;
  if (abs >= 1e6) return `${trim(usdt / 1e6)}M`;
  if (abs >= 1e3) return `${Math.round(usdt / 1e3)}K`;
  return String(Math.round(usdt));
}

const trim = (x: number) => (Math.abs(x) >= 100 ? String(Math.round(x)) : String(Number(x.toFixed(1))));
