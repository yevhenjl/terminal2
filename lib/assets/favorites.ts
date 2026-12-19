// Favorites (PRD §9): an ordered list of symbols kept in the server settings (`Settings.favorites`).
// Pure helpers only; the list itself is saved through `useSettings`.

/** Same format the settings schema accepts for a symbol. */
const SYMBOL = /^[A-Z0-9]{2,20}$/;

/** Adds the symbol at the end, or removes it if it is already there. */
export function toggleFavorite(favorites: readonly string[], symbol: string): string[] {
  return favorites.includes(symbol) ? favorites.filter((s) => s !== symbol) : [...favorites, symbol];
}

/**
 * Moves `symbol` to the place of `target` (drag and drop): dragged down, it lands after the target;
 * dragged up, before it. Unknown symbols leave the list as it is.
 */
export function moveFavorite(favorites: readonly string[], symbol: string, target: string): string[] {
  const from = favorites.indexOf(symbol);
  const to = favorites.indexOf(target);
  if (from === -1 || to === -1 || from === to) return [...favorites];
  const next = favorites.filter((s) => s !== symbol);
  next.splice(to, 0, symbol);
  return next;
}

/** The export file: an object, so later versions can add fields without breaking old files. */
export function exportFavorites(favorites: readonly string[]): string {
  return `${JSON.stringify({ kind: "scalp-terminal/favorites", version: 1, favorites }, null, 2)}\n`;
}

export type ImportResult = { ok: true; favorites: string[] } | { ok: false; error: string };

/**
 * Reads an exported file. Also takes a bare JSON array of symbols. Symbols are upper-cased and
 * de-duplicated (the first place wins); anything that is not a symbol makes the whole file invalid,
 * so a wrong file never half-replaces the list.
 */
export function parseFavoritesImport(text: string): ImportResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: "Файл не является JSON" };
  }
  const list = Array.isArray(data)
    ? data
    : data !== null && typeof data === "object" && Array.isArray((data as { favorites?: unknown }).favorites)
      ? (data as { favorites: unknown[] }).favorites
      : null;
  if (list === null) return { ok: false, error: "В файле нет списка избранного" };
  const favorites: string[] = [];
  for (const item of list) {
    const symbol = typeof item === "string" ? item.trim().toUpperCase() : "";
    if (!SYMBOL.test(symbol)) return { ok: false, error: `Неверный символ: ${JSON.stringify(item)}` };
    if (!favorites.includes(symbol)) favorites.push(symbol);
  }
  return { ok: true, favorites };
}
