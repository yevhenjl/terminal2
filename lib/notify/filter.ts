import type { Settings, Signal } from "@/lib/types";

export type SoundKind = "long" | "short" | "impulse";

/**
 * Whether a new Signal is worth a sound and a browser notification (PRD §10.4, §13.1, ticket 14):
 * a new Impulse always; a Breakout only at Breakout Strength ≥ `notify.minSr` (70 by default; the scalp rating
 * takes over this threshold in ticket 28); with «только избранное» only the trader's favorites, Impulse included.
 */
export function shouldNotify(signal: Signal, notify: Settings["notify"], favorites: readonly string[]): boolean {
  if (notify.favoritesOnly && !favorites.includes(signal.symbol)) return false;
  if (signal.kind === "impulse5m") return true;
  return signal.strength !== undefined && signal.strength >= notify.minSr;
}

/** Impulse has its own sound whatever its side; a Breakout sounds by its side. */
export function soundKind(signal: Signal): SoundKind {
  return signal.kind === "impulse5m" ? "impulse" : signal.side;
}

const SIDE = { long: "▲", short: "▼" } as const;

const pct = (value: number) => `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;

/** Title and body of the browser notification. */
export function notificationText(signal: Signal): { title: string; body: string } {
  const title = `${signal.symbol} ${SIDE[signal.side]}`;
  if (signal.kind === "impulse5m") {
    const move = signal.movePct === undefined ? "" : ` ${pct(signal.movePct)}`;
    return { title, body: `Импульс ≥5%/5m${move}` };
  }
  const strength = signal.strength === undefined ? "" : ` · сила ${Math.round(signal.strength)}`;
  const what = signal.state === "confirmed" ? "Пробой 15m подтверждён" : "Пробой 15m";
  return { title, body: `${what} ${signal.side === "long" ? "вверх" : "вниз"}${strength}` };
}
