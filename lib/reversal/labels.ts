import { DEFAULTS } from "@/config/defaults";
import type { ReversalComponents, ReversalState, Side } from "@/lib/types";
import type { ReversalRow } from "./events";

export const REVERSAL_LABEL: Record<ReversalState, string> = {
  trendAlive: "Тренд жив",
  exhaustion: "Истощение",
  trigger: "Триггер",
  cancelled: "Отмена",
};

export const reversalTone = ({ state, side }: Pick<ReversalRow, "state" | "side">): string =>
  state === "trigger" ? (side === "long" ? "text-emerald-400" : "text-red-400") : state === "exhaustion" ? "text-yellow-400" : "text-muted-foreground";

/** Components of E in the order of the PRD table (§10.7). */
export const COMPONENT_LABEL: Record<keyof ReversalComponents, string> = {
  vwap: "От VWAP",
  ema: "От EMA20",
  climax: "Объём",
  flow: "Агрессия",
  oiFunding: "OI и funding",
  liq: "Ликвидации",
  level: "Уровень",
  candle: "Свеча отказа",
  btc: "BTC",
};

export const tradeWord = (side: Side): string => (side === "long" ? "лонг" : "шорт");

/** The verdict in one line, beside the state. «Истощение роста», «Триггер шорта» are the texts of H23 and H24. */
export function verdict({ state, side, level, oneMinute, plan, b }: ReversalRow, price: (p: number) => string): { title: string; what: string } {
  const title = REVERSAL_LABEL[state];
  switch (state) {
    case "trendAlive":
      return { title, what: "против движения не входить" };
    case "exhaustion":
      // past the cap of streams, or while the candles do not load
      return {
        title: `${title} ${side === "short" ? "роста" : "падения"}`,
        what: oneMinute === "none" ? "нет 1m данных: триггер пока невозможен" : level === null ? "ждите слом структуры" : `ждите слом у ${price(level)}`,
      };
    case "trigger":
      return { title: `${title} ${tradeWord(side)}а`, what: "" };
    case "cancelled":
      return { title, what: plan ? `новый экстремум ${price(b.price)}` : `нет триггера за ${DEFAULTS.reversal.cancel.noTriggerMin} минут` };
  }
}
