import { hintRuleSettings, isQuietPlan, severityRank } from "@/lib/hints/rules";
import { isWatched } from "@/lib/notify/filter";
import type { RatingEvent } from "@/lib/rating/events";
import type { EngineEvent } from "@/lib/screener/engine";
import type { Hint, Settings } from "@/lib/types";
import { alertMessage, hintMessage } from "./message";
import type { TelegramSender } from "./sender";

/**
 * Hints about a move that has already happened: its coin nearly always carries the «перегрет» penalty, so an SR threshold
 * would silence them. The browser lets every Impulse through for the same reason (`shouldNotify`).
 */
const ANY_SR: readonly string[] = ["H05", "H23", "H24", "H25", "H28"];

/**
 * Whether a server Hint goes to Telegram (PRD §13.2): its rule is on, it is at least as severe as chosen, its coin passes
 * «только избранное» and has SR ≥ the threshold. A Breakout without an SR is judged by its Breakout Strength, as in the
 * browser. Plans that do not pay their costs are left out, as they are silent on the page.
 */
export function goesToTelegram(hint: Hint, sr: number | undefined, { telegram, hints, favorites }: Pick<Settings, "telegram" | "hints" | "favorites">): boolean {
  if (!telegram.enabled || !hintRuleSettings(hints, hint.ruleId).enabled || isQuietPlan(hint)) return false;
  if (severityRank(hint.severity) < severityRank(telegram.minSeverity) || !isWatched(hint.symbol, telegram, favorites)) return false;
  if (ANY_SR.includes(hint.ruleId)) return true;
  const score = sr ?? hint.payload.strength;
  return typeof score === "number" && score >= telegram.minSr;
}

export interface TelegramNotifierOptions {
  sender: Pick<TelegramSender, "send">;
  /** Read for every batch of Hints, so a change in the gear applies at once. */
  settings: () => Settings;
  /** Address of the terminal for the links, without a slash at the end. */
  baseUrl: string;
}

/** Turns the screener's events into Telegram messages; runs on the server, so it needs no open page. */
export class TelegramNotifier {
  private scores: RatingEvent["scores"] = {};
  /** SR of this second's Signals, by the `eventId` of the Hints derived from them. */
  private readonly signalSr = new Map<string, number>();

  constructor(private readonly opts: TelegramNotifierOptions) {}

  handle = (event: EngineEvent): void => {
    const { sender, baseUrl } = this.opts;
    switch (event.type) {
      case "tickers": // the first event of every second
        this.signalSr.clear();
        return;
      case "rating":
        this.scores = event.data.scores;
        return;
      case "signal": {
        const { id, state, sr } = event.data.signal;
        if (sr !== undefined) this.signalSr.set(state ? `${id}:${state}` : id, sr);
        return;
      }
      case "alert":
        // no filter: the trader asked for this very price
        if (this.opts.settings().telegram.enabled) sender.send({ severity: "critical", urgent: true, text: alertMessage(event.data, baseUrl) });
        return;
      case "hint": {
        const hints = event.data.hints.filter((h) => h.ruleId !== "H27"); // the `alert` event told of it, with its note
        if (hints.length === 0) return;
        const settings = this.opts.settings();
        for (const hint of hints) {
          const sr = this.signalSr.get(hint.eventId ?? "") ?? this.scores[hint.symbol]?.sr;
          if (goesToTelegram(hint, sr, settings)) sender.send({ severity: hint.severity, text: hintMessage(hint, sr, baseUrl) });
        }
      }
    }
  };
}
