import { DEFAULTS } from "@/config/defaults";
import type { ReversalComponents, ReversalState, Side } from "@/lib/types";
import type { EndedPlan, ReversalRow } from "./events";
import { enoughHistory } from "./history";
import { breakEvenPrice } from "./plan-lines";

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
export function verdict({ state, side, level, oneMinute, plan, b, tp1At }: ReversalRow, price: (p: number) => string): { title: string; what: string } {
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
      return { title: `${title} ${tradeWord(side)}а`, what: tp1At === null ? "" : "TP1 взят, стоп в безубыток" };
    case "cancelled":
      return { title, what: plan ? `новый экстремум ${price(b.price)}` : `нет триггера за ${DEFAULTS.reversal.cancel.noTriggerMin} минут` };
  }
}

/** Why a plan is over, in the prices of the server's own plan: it is the one the server judged. */
export function outcomeText({ outcome, plan }: Pick<EndedPlan, "outcome" | "plan">, price: (p: number) => string): string {
  const { timeStopBars, maxPlanBars, keepMin } = DEFAULTS.reversal;
  switch (outcome) {
    case "tp3":
      return `цена дошла до TP3 ${price(plan.tp[2])}`;
    case "breakEven":
      return `после TP1 цена вернулась в безубыток ${price(breakEvenPrice(plan))}`;
    case "timeStop":
      // a TP1 nearer than the costs counts only once the price is past the break-even
      return plan.rrNet[0] > 0
        ? `TP1 не взят за ${timeStopBars * 5} мин — закрыть`
        : `за ${timeStopBars * 5} мин цена не прошла TP1 и безубыток ${price(breakEvenPrice(plan))} — закрыть`;
    case "expired":
      return `TP1 взят, но TP3 не достигнут за ${(maxPlanBars * 5) / 60} ч — закрыть остаток`;
    case "dropped":
      return `нет данных по монете ${keepMin} мин, сервер больше не следит за планом`;
  }
}

export const signedR = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(2).replace(".", ",")}`;

/** The line «В похожих случаях» of the plan card: the numbers, and what they mean for this plan. */
export function historyText({ history, calibrated }: Pick<ReversalRow, "history" | "calibrated">): { text: string; verdict: string; tone: string } {
  if (!history) return { text: "В похожих случаях: нет данных, ", verdict: "не откалиброван бэктестом", tone: "" };
  const { n, tp1Share, expectancyR, seR } = history;
  const error = seR === null ? null : 2 * seR;
  const text = `В похожих случаях: TP1 раньше SL в ${Math.round(tp1Share * 100)}% (n = ${n.toLocaleString("ru-RU")}), ожидание ${signedR(expectancyR)}${error === null ? "" : ` ± ${error.toFixed(2).replace(".", ",")}`} R: `;
  if (calibrated) return { text, verdict: "бэктест подтвердил прибыль", tone: "text-emerald-400" };
  if (!enoughHistory(history)) return { text, verdict: "сделок мало, не подтверждено", tone: "" };
  return error !== null && expectancyR < -error
    ? { text, verdict: "на истории такие планы убыточны", tone: "font-semibold text-yellow-400" }
    : { text, verdict: "преимущество не подтверждено", tone: "" };
}
