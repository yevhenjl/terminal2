import type { AlertFiring } from "@/lib/alerts/events";
import { alertHint } from "@/lib/hints/derived";
import type { Settings, Severity, Signal } from "@/lib/types";

export type SoundKind = "long" | "short" | "impulse" | "hintInfo" | "hintWarning" | "hintCritical" | "alert";

/** «Только избранное» leaves the trader's favorites only. */
export const isWatched = (symbol: string, { favoritesOnly }: Pick<Settings["notify"], "favoritesOnly">, favorites: readonly string[]): boolean =>
  !favoritesOnly || favorites.includes(symbol);

/**
 * Whether a new Signal is worth a sound and a browser notification (PRD §10.4, §13.1, tickets 14 and 28):
 * a new Impulse always (an Impulse nearly always carries the «перегрет» penalty, so an SR threshold would silence it);
 * a Breakout at SR ≥ `notify.minSr` (70 by default), the SR of its symbol at the moment of the Signal. A Breakout the
 * rating does not rate (no SR: warming up, a filtered-out symbol) falls back to Breakout Strength ≥ the same threshold,
 * so it is not lost silently. With «только избранное» only the trader's favorites, Impulse included.
 */
export function shouldNotify(signal: Signal, notify: Settings["notify"], favorites: readonly string[]): boolean {
  if (!isWatched(signal.symbol, notify, favorites)) return false;
  if (signal.kind === "impulse5m") return true;
  const score = signal.sr ?? signal.strength;
  return score !== undefined && score >= notify.minSr;
}

/** Impulse has its own sound whatever its side; a Breakout sounds by its side. */
export function soundKind(signal: Signal): SoundKind {
  return signal.kind === "impulse5m" ? "impulse" : signal.side;
}

/** A Hint sounds by its severity (PRD §13.1). */
export function hintSound(severity: Severity): SoundKind {
  return severity === "critical" ? "hintCritical" : severity === "warning" ? "hintWarning" : "hintInfo";
}

const SIDE = { long: "▲", short: "▼" } as const;

const pct = (value: number) => `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;

/** Title and body of the browser notification. */
export function notificationText(signal: Signal): { title: string; body: string } {
  const title = `${signal.symbol} ${SIDE[signal.side]}`;
  if (signal.kind === "impulse5m") {
    const move = signal.movePct === undefined ? "" : ` ${pct(signal.movePct)}`;
    const sr = signal.sr === undefined ? "" : ` · SR ${Math.round(signal.sr)}`;
    return { title, body: `Импульс ≥5%/5m${move}${sr}` };
  }
  const sr = signal.sr === undefined ? "" : ` · SR ${Math.round(signal.sr)}`;
  const strength = signal.strength === undefined ? "" : ` · сила ${Math.round(signal.strength)}`;
  const what = signal.state === "confirmed" ? "Пробой 15m подтверждён" : "Пробой 15m";
  return { title, body: `${what} ${signal.side === "long" ? "вверх" : "вниз"}${sr}${strength}` };
}

/** The same for a fired Price Alert: the words of its Hint, and the trader's note. */
export function alertNotificationText(firing: AlertFiring): { title: string; body: string } {
  const { symbol, note } = firing.alert;
  return { title: `${symbol} ${SIDE[firing.side]}`, body: [alertHint(firing).text, note].filter(Boolean).join(" · ") };
}
