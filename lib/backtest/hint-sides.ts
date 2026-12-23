import { DEFAULTS } from "@/config/defaults";
import type { HintPayload, HintRuleId } from "@/lib/hints/rules";
import { returnPct } from "@/lib/indicators/scalp";
import { direction } from "@/lib/rating/score";
import type { Candle, Side } from "@/lib/types";

/** What the side of a Hint may be read from besides its payload. */
export interface HintMoment {
  /** The chart's 5m candles, the forming one last. */
  candles: readonly Candle[];
}

const against = (side: unknown): Side => (side === "long" ? "short" : "long");
const own = (p: HintPayload): Side => p.side as Side;

/**
 * The Hints that history has data for (PRD §12.2), and the trade each of them speaks for: the backtest needs a direction d,
 * and most texts only imply one. `text` says it in the report.
 */
export const HINT_SIDES = {
  H04: { side: (p) => against(p.side), text: "против ложного пробоя" },
  // an extension grid has its zone beyond the candle, in the direction of its move
  H08: { side: (p, { candles }) => {
    const anchor = candles.at(-2)!;
    return Number(p.from) + Number(p.to) > anchor.h + anchor.l ? "short" : "long";
  }, text: "разворот от зоны" },
  H09: { side: own, text: "по движению цены" },
  H10: { side: () => "short", text: "против роста" },
  H12: { side: (_, { candles }) => (candles.at(-1)!.c >= candles.at(-1)!.o ? "long" : "short"), text: "по направлению свечи" },
  H14: { side: (p) => against(p.crowd), text: "против толпы" },
  H15: { side: own, text: "против нового экстремума" },
  // a flat market has no side: d of the rating (PRD §10.6 step 2). The Hint is right when this does worse than elsewhere
  H17: { side: (_, { candles }) => direction(null, null, returnPct(candles.slice(0, -1).map((c) => c.c), DEFAULTS.rating.hourBars), "momentum")?.side ?? "long", text: "по движению за час" },
  H20: { side: own, text: "вслед за BTC" },
  H21: { side: (p) => (p.zone === "R" ? "short" : "long"), text: "отскок от зоны" },
  H22: { side: own, text: "разворот после снятия" },
  H26: { side: (p) => (p.band === "upper" ? "short" : "long"), text: "возврат к VWAP" },
} as const satisfies Partial<Record<HintRuleId, { side: (payload: HintPayload, now: HintMoment) => Side; text: string }>>;

export type HistoryHintId = keyof typeof HINT_SIDES;
export const isHistoryHint = (id: string): id is HistoryHintId => Object.hasOwn(HINT_SIDES, id);
