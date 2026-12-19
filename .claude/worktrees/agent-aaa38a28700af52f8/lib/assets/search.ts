/** Ticker as shown in the list: the symbol without its USDT quote. */
export function tickerOf(symbol: string): string {
  return symbol.endsWith("USDT") ? symbol.slice(0, -4) : symbol;
}

// Russian (ЙЦУКЕН) and Ukrainian layouts onto the QWERTY keys they share
const LAYOUT: Record<string, string> = {
  й: "q", ц: "w", у: "e", к: "r", е: "t", н: "y", г: "u", ш: "i", щ: "o", з: "p",
  ф: "a", ы: "s", і: "s", в: "d", а: "f", п: "g", р: "h", о: "j", л: "k", д: "l",
  я: "z", ч: "x", с: "c", м: "v", и: "b", т: "n", ь: "m",
};

/** «иес» typed with the wrong layout becomes «btc» (PRD §9); lower-cases the query. */
export function fixKeyboardLayout(query: string): string {
  return [...query.toLowerCase()].map((ch) => LAYOUT[ch] ?? ch).join("");
}

/**
 * Symbols whose ticker contains the query, case-insensitive; matches at the start of the ticker come first,
 * then matches at the start once a leading multiplier (`1000PEPE` → `PEPE`) is ignored, then inner matches.
 * Inside each group the given order is kept, so the current sort still shows.
 */
export function searchSymbols(symbols: readonly string[], query: string): string[] {
  const q = fixKeyboardLayout(query.trim());
  if (q === "") return [...symbols];
  const tiers: string[][] = [[], [], []];
  for (const symbol of symbols) {
    const ticker = tickerOf(symbol).toLowerCase();
    if (ticker.startsWith(q)) tiers[0].push(symbol);
    else if (ticker.replace(/^\d+/, "").startsWith(q)) tiers[1].push(symbol);
    else if (ticker.includes(q)) tiers[2].push(symbol);
  }
  return tiers.flat();
}
