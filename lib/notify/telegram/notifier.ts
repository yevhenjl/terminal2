import { DEFAULTS } from "@/config/defaults";
import { hintRuleSettings, isQuietPlan, severityRank } from "@/lib/hints/rules";
import { isWatched } from "@/lib/notify/filter";
import type { RatingEvent } from "@/lib/rating/events";
import type { ReversalRow } from "@/lib/reversal/events";
import type { EngineEvent } from "@/lib/screener/engine";
import type { Hint, Settings } from "@/lib/types";
import { adviceMessage, alertMessage, btcFallMessage, hintMessage, retestMessage, wokeUpMessage } from "./message";
import type { TelegramSender } from "./sender";

/**
 * Hints about a move that has already happened: its coin nearly always carries the «перегрет» penalty, so an SR threshold
 * would silence them. The browser lets every Impulse through for the same reason (`shouldNotify`).
 */
const ANY_SR: readonly string[] = ["H05", "H23", "H24", "H28", "H33"];

/** «Падение вместе с BTC»: the coins of a minute come in one event and go as one message, by a switch of its own. */
const BTC_FALL = "H34";

/** «Возможен пробой вверх / вниз»: a Breakout in «Готовится». */
const LIKELY: readonly string[] = ["H01", "H02"];

/** The Reversal Setup of a Hint: its `eventId` is the Setup's id and the state it entered. */
const setupOf = ({ eventId = "" }: Hint): string => eventId.slice(0, eventId.lastIndexOf(":"));

/**
 * A Trigger that goes as «Рекомендую войти»: the one event with an entry and a stop of the server's own. Not a plan the page
 * draws grey (unpaid, or its stop too wide). The Hint does not say how wide the stop is: without the row it goes.
 */
const isAdvice = ({ ruleId, payload }: Hint, row: ReversalRow | undefined, { telegram }: Pick<Settings, "telegram">): boolean =>
  telegram.entryAdvice && ruleId === "H24" && payload.unpaid === undefined && !row?.plan?.wideStop;

/**
 * Whether a server Hint goes to Telegram (PRD §13.2): its rule is on, it is at least as severe as chosen, its coin passes
 * «только избранное» and has SR ≥ the threshold. A Breakout without an SR is judged by its Breakout Strength, as in the
 * browser. Plans that do not pay their costs are left out, as they are silent on the page. A cancelled plan (H25) is not
 * asked here: it goes when its Trigger did. H01 and H02 are the trader's own switch: off, none goes; on, one with a high
 * Breakout Strength goes whatever the severity and SR chosen, and a weaker one is asked like any other. A Trigger that
 * goes as advice is not asked for them either.
 */
function passes(hint: Hint, sr: number | undefined, settings: Pick<Settings, "telegram" | "hints" | "favorites">, advice: boolean): boolean {
  const { telegram, hints, favorites } = settings;
  if (!telegram.enabled || !hintRuleSettings(hints, hint.ruleId).enabled || isQuietPlan(hint)) return false;
  if (!isWatched(hint.symbol, telegram, favorites)) return false;
  if (advice) return true;
  if (LIKELY.includes(hint.ruleId)) {
    if (!telegram.likelyBreakout) return false;
    if (Number(hint.payload.strength) >= DEFAULTS.notify.telegram.likelyBreakoutMinStrength) return true;
  }
  if (severityRank(hint.severity) < severityRank(telegram.minSeverity)) return false;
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
  /** Rows of this second's Triggers, by Setup: the H24 Hint that follows carries no reasons. */
  private readonly triggerRows = new Map<string, ReversalRow>();

  /** Reversal Setups whose Trigger went to the chat; in memory, so a restart forgets them. */
  private readonly triggered = new Set<string>();

  /** When the «Просыпается» messages of the last hour went. */
  private wokeUp: number[] = [];

  constructor(private readonly opts: TelegramNotifierOptions) {}

  handle = (event: EngineEvent): void => {
    const { sender, baseUrl } = this.opts;
    switch (event.type) {
      case "tickers": // the first event of every second
        this.signalSr.clear();
        this.triggerRows.clear();
        return;
      case "reversal": // published before the Hints of its rows
        for (const row of event.data.rows) if (row.state === "trigger") this.triggerRows.set(row.id, row);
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
      case "retest": {
        // the trader's own choices: neither the severity nor the SR is asked
        const { telegram, favorites } = this.opts.settings();
        if (!telegram.enabled) return;
        for (const retest of event.data.retests) {
          if (!(retest.kind === "level" ? telegram.levelRetest : telegram.slopingRetest)) continue;
          if (isWatched(retest.symbol, telegram, favorites)) sender.send({ severity: "warning", text: retestMessage(retest, baseUrl) });
        }
        return;
      }
      case "wokeUp": {
        // the trader's own choices again; the cap is for the hour in which the whole market wakes
        const { telegram, favorites } = this.opts.settings();
        const { ts, rows } = event.data;
        this.wokeUp = this.wokeUp.filter((t) => ts - t < 3_600_000);
        for (const row of rows) {
          if (!telegram.enabled || !(row.strong ? telegram.wakingStrong : telegram.waking) || !isWatched(row.symbol, telegram, favorites)) continue;
          if (this.wokeUp.length >= DEFAULTS.waking.telegram.maxPerHour) return;
          this.wokeUp.push(ts);
          sender.send({ severity: "warning", text: wokeUpMessage(row, baseUrl) });
        }
        return;
      }
      case "hint": {
        const told = event.data.hints.filter((h) => h.ruleId !== "H27"); // the `alert` event told of it, with its note
        if (told.length === 0) return;
        const settings = this.opts.settings();
        this.btcFalls(told.filter((h) => h.ruleId === BTC_FALL), settings);
        const hints = told.filter((h) => h.ruleId !== BTC_FALL);
        for (const hint of hints) {
          const sr = this.signalSr.get(hint.eventId ?? "") ?? this.scores[hint.symbol]?.sr;
          const row = this.triggerRows.get(setupOf(hint));
          const advice = isAdvice(hint, row, settings);
          if (!this.goes(hint, sr, settings, advice)) continue;
          sender.send(advice
            // asked for, so a full queue does not drop it with the info; an «enter now» is worthless late
            ? { severity: hint.severity === "critical" ? "critical" : "warning", staleMin: DEFAULTS.notify.telegram.adviceStaleMin, text: adviceMessage(hint, row, baseUrl) }
            : { severity: hint.severity, text: hintMessage(hint, sr, baseUrl) });
        }
      }
    }
  };

  /** Neither the severity nor the SR is asked: the trader's own choice again, and it is worth something for a minute only. */
  private btcFalls(hints: readonly Hint[], { telegram, hints: rules, favorites }: Settings): void {
    if (!telegram.enabled || !telegram.btcFall || !hintRuleSettings(rules, BTC_FALL).enabled) return;
    const watched = hints.filter((h) => isWatched(h.symbol, telegram, favorites));
    if (watched.length === 0) return;
    this.opts.sender.send({ severity: "critical", urgent: true, staleMin: DEFAULTS.screener.btcFall.telegramStaleMin, text: () => btcFallMessage(watched, this.opts.baseUrl) });
  }

  private goes(hint: Hint, sr: number | undefined, settings: Settings, advice: boolean): boolean {
    // whoever heard of a plan has to hear that it is over, whatever the severity; nobody else needs to
    if (hint.ruleId === "H25") return this.triggered.delete(setupOf(hint)) && settings.telegram.enabled && hintRuleSettings(settings.hints, "H25").enabled;
    const goes = passes(hint, sr, settings, advice);
    if (goes && hint.ruleId === "H24") this.triggered.add(setupOf(hint));
    return goes;
  }
}
