import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import { signedR } from "@/lib/reversal/labels";
import type { SignalKind } from "@/lib/types";

/** What the Signals of a kind gave in a run of the backtest: mean R after costs. A Breakout is entered when it is confirmed. */
const signalHistory = z.object({
  n: z.number(), avgR: z.number(),
  /** Standard error of `avgR`; null when the run has too few days for one. */
  seR: z.number().nullable(),
  /** Coins and period of the run, ms; `to` is exclusive. */
  coins: z.number(), from: z.number(), to: z.number(),
});
export type SignalHistory = z.infer<typeof signalHistory>;

/** Answer of `GET /api/backtest/signals`; null for a kind no run has measured as the trader trades it now. */
export const signalHistoriesResponse = z.object({ impulse5m: signalHistory.nullable(), breakout15m: signalHistory.nullable() });
export type SignalHistories = z.infer<typeof signalHistoriesResponse>;

const SIGNAL_OF: Partial<Record<string, SignalKind>> = { H03: "breakout15m", H05: "impulse5m" };
/** The Signal whose history belongs on the card of a Hint: the Impulse (H05) and the confirmed Breakout (H03). */
export const hintSignal = (ruleId: string): SignalKind | null => SIGNAL_OF[ruleId] ?? null;

const day = (ms: number) => new Date(ms).toLocaleDateString("ru-RU", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" });

/** The numbers, what they mean, and for the tooltip what they were counted on. */
export function signalHistoryText(history: SignalHistory | null): { text: string; verdict: string; tone: string; title: string } {
  if (!history) {
    return { text: "", verdict: "нет данных", tone: "", title: "Нет прогона с вашей комиссией и стандартными барьерами. Сделать его можно на странице «Бэктест»" };
  }
  const { n, avgR, seR, coins, from, to } = history;
  const error = seR === null ? null : 2 * seR;
  const text = `${signedR(avgR)}${error === null ? "" : ` ± ${error.toFixed(2).replace(".", ",")}`} R после издержек (n = ${n.toLocaleString("ru-RU")}), `;
  const title = `Средний результат сделки в бэктесте: монет ${coins}, ${day(from)} – ${day(to - 1)}, тейк и стоп 1 ATR, вход по рынку, лонг и шорт вместе`;
  if (n < DEFAULTS.backtest.minEvents) return { text, title, verdict: "сделок мало", tone: "" };
  if (error !== null && avgR < -error) return { text, title, verdict: "сигнал убыточен", tone: "font-semibold text-yellow-400" };
  if (error !== null && avgR > error) return { text, title, verdict: "прибыль больше ошибки", tone: "text-emerald-400" };
  return { text, title, verdict: "преимущество не подтверждено", tone: "" };
}
