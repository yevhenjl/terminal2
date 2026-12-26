import { DEFAULTS } from "@/config/defaults";
import type { ReversalRow } from "@/lib/reversal/events";
import type { BreakoutRow, ImpulseRow } from "@/lib/screener/events";
import type { Hint, Settings } from "@/lib/types";
import { derivedHolds } from "./derived";
import { hintRuleSettings, isMarketWide, severityRank } from "./rules";

const CFG = DEFAULTS.hints;

/** What the page draws; replaced as a whole on every change (for `useSyncExternalStore`). */
export interface HintView {
  /** Cards on the chart, newest first, at most `maxVisible`; none while hidden with `H`. */
  toasts: readonly Hint[];
  /** Hints of the session about the symbols that were on the chart, newest first. */
  history: readonly Hint[];
  hidden: boolean;
}

/** A firing's id, the Hint's `eventId`, begins with the id of its alert. */
const alertIdOf = (hint: Hint): string | undefined => hint.eventId?.split(":")[0];

interface Entry {
  hint: Hint;
  /** Local time it reached the page: the card's lifetime counts from here. */
  at: number;
  /** Clicked away, or its condition is over: no card any more. */
  closed: boolean;
}

/**
 * The page's Hints (PRD §11.1): which cards are on the chart, and the session's history behind the bell. Server Hints
 * of other symbols wait aside until the trader opens their symbol; then they join the history, and show as cards if
 * they still would. A fired Price Alert (H27) and the news of the whole market (H28, H33) do not wait.
 */
export class HintCenter {
  /** Oldest first. */
  private history: Entry[] = [];
  private readonly aside = new Map<string, Entry[]>();
  private symbol = "";
  private hidden = false;
  private settings: Settings["hints"] = {};
  private watches: (symbol: string) => boolean = () => true;
  private view: HintView = { toasts: [], history: [], hidden: false };
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly newListeners = new Set<(hint: Hint) => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (): HintView => this.view;

  /** Called for every new Hint that gets a card on the chart, for its sound. */
  onNew(listener: (hint: Hint) => void): () => void {
    this.newListeners.add(listener);
    return () => this.newListeners.delete(listener);
  }

  add(hint: Hint): void {
    if (!hintRuleSettings(this.settings, hint.ruleId).enabled) return;
    const here = this.isHere(hint);
    const list = here ? this.history : (this.aside.get(hint.symbol) ?? []);
    if (list.some((e) => e.hint.id === hint.id)) return;
    // a repeating Price Alert has one card, the last one: the older ones would each want a click
    if (hint.ruleId === "H27") for (const e of list) if (e.hint.ruleId === "H27" && alertIdOf(e.hint) === alertIdOf(hint)) e.closed = true;
    list.push({ hint, at: Date.now(), closed: false });
    if (!here) {
      this.aside.set(hint.symbol, list.slice(-CFG.keepPerSymbol));
      return;
    }
    this.history = list.slice(-CFG.historyMax);
    this.refresh();
    if (!this.hidden && this.loudEnough(hint)) for (const listener of this.newListeners) listener(hint);
  }

  /** The symbol on the chart changed. */
  setSymbol(symbol: string): void {
    if (symbol === this.symbol) return;
    this.symbol = symbol;
    const waiting = this.aside.get(symbol);
    if (waiting) {
      this.aside.delete(symbol);
      this.history = [...this.history, ...waiting].sort((a, b) => a.hint.ts - b.hint.ts).slice(-CFG.historyMax);
    }
    this.refresh();
  }

  /** `watches`: the coins whose moves (H28, H33) are told on every chart, all or the favorites (`notify.favoritesOnly`). */
  configure(settings: Settings["hints"], watches: (symbol: string) => boolean = () => true): void {
    this.settings = settings;
    this.watches = watches;
    this.refresh();
  }

  /** `H`: no cards, the history goes on. */
  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    this.refresh();
  }

  /** The trader clicked the card away. */
  dismiss(id: string): void {
    this.close((hint) => hint.id === id);
  }

  /** The condition is over: a critical card goes at once, the others run out on their own (PRD §11.1). */
  end(id: string): void {
    this.close((hint) => hint.id === id && hint.severity === "critical");
  }

  /** The Signal rows changed: critical cards whose Signal is over go. */
  syncSignals(impulses: readonly ImpulseRow[], breakouts: readonly BreakoutRow[], reversals: readonly ReversalRow[] = []): void {
    this.close((hint) => hint.severity === "critical" && hint.eventId !== undefined && !derivedHolds(hint, impulses, breakouts, reversals));
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private close(matches: (hint: Hint) => boolean): void {
    let changed = false;
    for (const list of [this.history, ...this.aside.values()]) {
      for (const entry of list) {
        if (entry.closed || !matches(entry.hint)) continue;
        entry.closed = true;
        changed = true;
      }
    }
    if (changed) this.refresh();
  }

  /**
   * About the chart's symbol, or for whatever chart is open: a fired alert, which the trader set to be called back to its
   * symbol, and a pump at a 4h level or 10% within an hour, which are news of the whole market.
   */
  private isHere({ ruleId, symbol }: Hint): boolean {
    return symbol === this.symbol || ruleId === "H27" || (isMarketWide(ruleId) && this.watches(symbol));
  }

  /** The newest Hints; moves of other coins do not push out a critical card that would be there without them. */
  private cards(open: readonly Hint[]): Hint[] {
    const own = open.filter((h) => !isMarketWide(h.ruleId) || h.symbol === this.symbol);
    const kept = own.slice(0, CFG.maxVisible).filter((h) => h.severity === "critical");
    const rest = open.filter((h) => !kept.includes(h)).slice(0, CFG.maxVisible - kept.length);
    return open.filter((h) => kept.includes(h) || rest.includes(h));
  }

  private loudEnough(hint: Hint): boolean {
    return severityRank(hint.severity) >= severityRank(hintRuleSettings(this.settings, hint.ruleId).minSeverity);
  }

  private refresh(): void {
    const now = Date.now();
    const known = this.history.filter((e) => hintRuleSettings(this.settings, e.hint.ruleId).enabled).reverse();
    const open = known.filter((e) => !e.closed && this.isHere(e.hint) && expiresAt(e) > now && this.loudEnough(e.hint));
    this.view = {
      toasts: this.hidden ? [] : this.cards(open.map((e) => e.hint)),
      history: known.map((e) => e.hint),
      hidden: this.hidden,
    };
    this.dispose();
    const next = Math.min(...open.map(expiresAt));
    if (Number.isFinite(next)) this.timer = setTimeout(() => this.refresh(), next - now);
    for (const listener of this.listeners) listener();
  }
}

function expiresAt({ hint, at }: Entry): number {
  return hint.severity === "critical" ? Infinity : at + CFG.autoHideSec[hint.severity] * 1000;
}
