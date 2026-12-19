import type { TickerRow } from "@/lib/screener/events";
import { searchSymbols, tickerOf } from "./search";

export type SortKey = "ticker" | "change5m" | "change24h" | "turnover";
export type SortDir = "asc" | "desc";

export interface ListView {
  sort: SortKey;
  dir: SortDir;
  /** Hide symbols with a 24h turnover below this, in USDT. */
  minQuoteVol: number;
  query: string;
}

const value = (row: TickerRow, key: SortKey): string | number | null => {
  switch (key) {
    case "ticker": return tickerOf(row.symbol);
    case "change5m": return row.change5mPct;
    case "change24h": return row.change24hPct;
    case "turnover": return row.quoteVolume24h;
  }
};

/** Sorted copy of `rows`; a missing value (no 5m change yet) goes last whichever way the list is sorted. */
export function sortRows(rows: readonly TickerRow[], key: SortKey, dir: SortDir): TickerRow[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = value(a, key);
    const y = value(b, key);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return x < y ? -sign : x > y ? sign : 0;
  });
}

/** The symbols the list shows, in order: liquidity filter, then sort, then search (prefix matches first). */
export function visibleSymbols(rows: readonly TickerRow[], view: ListView): string[] {
  const liquid = rows.filter((r) => r.quoteVolume24h >= view.minQuoteVol);
  return searchSymbols(sortRows(liquid, view.sort, view.dir).map((r) => r.symbol), view.query);
}

/**
 * The «Избранное» tab: favorites in the trader's own order (no sort, no liquidity filter: the trader picked
 * them), then the search. A favorite the server does not list (delisted, or the list is still loading) has
 * no row to draw and is skipped, but stays in the saved list.
 */
export function visibleFavorites(rows: readonly TickerRow[], favorites: readonly string[], query: string): string[] {
  const listed = new Set(rows.map((r) => r.symbol));
  return searchSymbols(favorites.filter((s) => listed.has(s)), query);
}

/** `120M`, `1.25B`, `850K` (PRD §9). */
export function formatTurnover(usdt: number): string {
  const scaled = (divisor: number, unit: string) => {
    const x = usdt / divisor;
    return `${x >= 100 ? Math.round(x) : Number(x.toPrecision(3))}${unit}`;
  };
  if (usdt >= 1e9) return scaled(1e9, "B");
  if (usdt >= 1e6) return scaled(1e6, "M");
  if (usdt >= 1e3) return scaled(1e3, "K");
  return String(Math.round(usdt));
}

/** `+1.23%`, `-0.50%`, `—` for a value that does not exist yet. */
export function formatPct(pct: number | null): string {
  if (pct === null) return "—";
  const text = pct.toFixed(2);
  return pct > 0 && text !== "0.00" ? `+${text}%` : `${text}%`;
}
