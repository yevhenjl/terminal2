import { z } from "zod";
import { SYMBOL_LETTER as L } from "@/lib/exchange/symbol";

/** A Bybit USDT perpetual that can carry OI for a Binance symbol. */
export interface BybitInstrument { symbol: string; baseCoin: string; }

const instrumentsPage = z.object({
  list: z.array(
    z.object({
      symbol: z.string(),
      contractType: z.string(),
      status: z.string(),
      baseCoin: z.string(),
      quoteCoin: z.string(),
    }).loose(),
  ),
  nextPageCursor: z.string().optional().default(""),
});

/**
 * One page of `/v5/market/instruments-info?category=linear` (the `result` object): only TRADING USDT
 * perpetuals (`LinearPerpetual`), the counterpart of Binance's `PERPETUAL` filter (PRD §2).
 */
export function parseInstrumentsPage(result: unknown): { instruments: BybitInstrument[]; nextPageCursor: string } {
  const page = instrumentsPage.parse(result);
  const instruments = page.list
    .filter((i) => i.contractType === "LinearPerpetual" && i.quoteCoin === "USDT" && i.status === "Trading")
    .map((i) => ({ symbol: i.symbol, baseCoin: i.baseCoin }));
  return { instruments, nextPageCursor: page.nextPageCursor };
}

const PREFIXED = new RegExp(`^(10{3,})([${L}][${L}0-9]*)$`, "u");
const SUFFIXED = new RegExp(`^([${L}][${L}0-9]*?[${L}])(10{3,})$`, "u");

/**
 * A base asset split into the coin and its quantity multiplier: `1000PEPE` → PEPE × 1000, `1000000MOG` →
 * MOG × 10⁶, Bybit's suffix form `SHIB1000` → SHIB × 1000. Only powers of ten from 1000 count, so `1INCH`
 * stays itself.
 */
export function splitMultiplier(base: string): { coin: string; multiplier: number } {
  const prefix = PREFIXED.exec(base);
  if (prefix) return { coin: prefix[2], multiplier: Number(prefix[1]) };
  const suffix = SUFFIXED.exec(base);
  if (suffix) return { coin: suffix[1], multiplier: Number(suffix[2]) };
  return { coin: base, multiplier: 1 };
}

/** Where a Binance symbol's OI lives on Bybit: Bybit quantity × `qtyMultiplier` = quantity in Binance's units. */
export interface BybitMapping { bybitSymbol: string; qtyMultiplier: number; }

function byCoin<T>(items: T[], base: (item: T) => string): Map<string, { item: T; multiplier: number }[]> {
  const groups = new Map<string, { item: T; multiplier: number }[]>();
  for (const item of items) {
    const { coin, multiplier } = splitMultiplier(base(item));
    const group = groups.get(coin) ?? [];
    group.push({ item, multiplier });
    groups.set(coin, group);
  }
  return groups;
}

/**
 * Binance ↔ Bybit mapping (PRD §2): same coin, USDT, perpetual. Prefixes become a quantity multiplier
 * (Binance `1000PEPEUSDT` ↔ Bybit `1000PEPEUSDT` is 1:1, Binance `1000SHIBUSDT` ↔ Bybit `SHIBUSDT` is
 * 1/1000). When either exchange has more than one contract for the coin the match is ambiguous and the
 * symbol counts as absent on Bybit: its OI is Binance-only.
 */
export function mapToBybit(
  binance: { symbol: string; baseAsset: string }[], bybit: BybitInstrument[],
): Map<string, BybitMapping> {
  const ours = byCoin(binance, (s) => s.baseAsset);
  const theirs = byCoin(bybit, (i) => i.baseCoin);
  const mapping = new Map<string, BybitMapping>();
  for (const [coin, group] of ours) {
    const match = theirs.get(coin);
    if (group.length !== 1 || match?.length !== 1) continue;
    const [{ item: b, multiplier: ourMult }] = group;
    const [{ item: y, multiplier: theirMult }] = match;
    mapping.set(b.symbol, { bybitSymbol: y.symbol, qtyMultiplier: theirMult / ourMult });
  }
  return mapping;
}
