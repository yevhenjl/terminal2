import { DEFAULTS } from "@/config/defaults";
import { formatUsdt } from "@/lib/book/bins";
import { pullsText } from "@/lib/book/walls";
import { HTF_LABEL } from "@/lib/levels/period";
import { touchesText } from "@/lib/levels/sloping";
import type { HtfTF } from "@/lib/types";
import type { HintPayload, HintRuleId } from "./rules";

/** Digits as the exchange writes them: no grouping, no exponent for a price like 0.00000123. */
export const num = (value: number | string | undefined, maximumFractionDigits = 12): string =>
  typeof value === "number" ? value.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits }) : (value ?? "—");

const signed = (value: number | string | undefined, digits: number): string =>
  `${typeof value === "number" && value > 0 ? "+" : ""}${num(value, digits)}`;

const htf = (value: number | string | undefined): string => HTF_LABEL[value as HtfTF] ?? "";

const sideOf = (p: HintPayload): string => (p.side === "long" ? "лонга" : "шорта");

/** What such entries gave on history, for H34 (`.scratch/btc-fall/RESULTS.md`): with the worst one, the stop is far. */
export function btcFallHistory(): string {
  const { meanPct, winsOfTen, worstPct, n } = DEFAULTS.screener.btcFall.tested;
  return `На истории в среднем ${signed(meanPct, 1)}% после издержек, в плюсе ${winsOfTen} из 10, худший ${worstPct}% (${n} случаев)`;
}

/** Russian texts of the hints (PRD §11.3), at most 80 characters each; the numbers come from the rule's payload. */
const TEXTS: Record<HintRuleId, (p: HintPayload) => string> = {
  H01: (p) => `Внимание! Возможен пробой вверх (${num(p.level)}, ${num(p.dist, 2)}%)`,
  H02: (p) => `Внимание! Возможен пробой вниз (${num(p.level)}, ${num(p.dist, 2)}%)`,
  H03: (p) => `Пробой подтверждён объёмом ×${num(p.rvol, 1)}`,
  H04: (p) => `Ложный пробой ${num(p.level)}, осторожно с входом`,
  H05: (p) => `Импульс ${signed(p.pct, 1)}% за 5 мин, риск отката`,
  // «плотность», not the PRD's «стена»: the UI has one word for a Wall (GLOSSARY)
  H06: (p) => `Цена у плотности на ${p.wall === "ask" ? "продажу" : "покупку"}: ${formatUsdt(Number(p.usdt))} на ${num(p.price)}`,
  H07: (p) => `Плотность ${formatUsdt(Number(p.usdt))} на ${num(p.price)} снята, возможен спуфинг`,
  H29: (p) => `Плотность ${formatUsdt(Number(p.usdt))} на ${num(p.price)}: ${pullsText(Number(p.pulls))} за ${DEFAULTS.book.wall.repeat.windowMin} мин, возможен спуфинг`,
  H08: () => "Цена в зоне Fib 1.414–1.618, частая зона разворота/фиксации",
  H09: () => "OI растёт вместе с ценой, движение поддержано",
  H10: () => "Рост на закрытии шортов (сквиз), импульс может угаснуть",
  H11: (p) => `Каскад ликвидаций ${p.liquidated === "short" ? "шортов" : "лонгов"}: ${formatUsdt(Number(p.usdt))} за минуту`,
  H12: (p) => `Аномальный объём ×${num(p.x, 1)}`,
  H13: (p) => `Перевес ${p.side === "short" ? "продавцов" : "покупателей"} в стакане ${num(p.pct, 0)}%`,
  H14: (p) => `Толпа в ${p.crowd === "short" ? "шортах" : "лонгах"}, риск выноса`,
  // which extreme is not confirmed: without it the trader would have to look for the direction
  H15: (p) => `Дивергенция цены и CVD: новый ${p.side === "long" ? "минимум" : "максимум"} только у цены`,
  H16: () => "Данные устарели, не принимайте решений",
  H17: () => "Боковик: пробои часто ложные",
  H18: (p) => `Расчёт funding через ${num(p.min, 0)} мин, возможна волатильность`,
  H19: (p) => `Спред расширен до ${num(p.bps, 2)} б.п., вход дороже`,
  H20: (p) => `BTC двигается ${signed(p.pct, 1)}%, монета усилит движение`,
  H21: (p) => `Цена у зоны ${htf(p.tf)} ${num(p.from)}–${num(p.to)} (сила ${num(p.s, 0)})`,
  H22: (p) => {
    const label = p.level === "zone" ? `зоной ${htf(p.tf)} S${num(p.s, 0)}` : `${htf(p.tf)} ${p.level}`;
    return p.side === "long"
      ? `Снятие ликвидности под ${label}, возврат над уровень: возможен разворот`
      : `Снятие ликвидности над ${label}, возврат под уровень: возможен разворот`;
  },
  H23: (p) => `Истощение ${p.move === "up" ? "роста" : "падения"}: E ${num(p.e, 0)}, ждите слом структуры${p.level === undefined ? "" : ` у ${num(p.level)}`}`,
  H24: (p) => `Триггер ${sideOf(p)}: вход ${num(p.entry)}, SL ${num(p.sl)}, TP1 ${num(p.tp1)}, R:R ${num(p.rr, 1)}`,
  H25: (p) => `План ${sideOf(p)} отменён: новый экстремум ${num(p.price)}`,
  H26: (p) => `Цена за VWAP ${p.band === "lower" ? "-" : "+"}2.5σ (${signed(p.pct, 2)}%), растяжение`,
  H27: (p) => p.tf === undefined
    ? `Алерт ${p.symbol}: цена ${num(p.price)} ${p.side === "long" ? "▲" : "▼"}`
    : `Алерт ${p.symbol}: закрытие ${p.tf} ${p.side === "long" ? "выше" : "ниже"} ${num(p.price)}`,
  // no word of what comes next: such a move went on and turned back equally often
  H33: (p) => `${p.symbol}: ${signed(p.pct, 1)}% за час`,
  H34: (p) => `${p.symbol} ${signed(p.pct, 1)}% за минуту с BTC: вход сейчас, тейк ${num(p.take)}, ${DEFAULTS.screener.btcFall.exitMin} мин`,
  // most of a pump's first levels are behind it when it is recognised: «дошёл» would be wrong of a price far above one
  H30: (p) => `Цена вернулась к пробитой 4ч наклонной ${num(p.price)} (${touchesText(Number(p.touches))})`,
  H31: (p) => `Сняты равные ${p.edge === "low" ? "минимумы" : "максимумы"} ${num(p.price)}, закрытие обратно`,
  H32: (p) => `BOS 15m ${p.edge === "low" ? "вверх" : "вниз"} через ${num(p.price)} после снятия ${p.edge === "low" ? "EQL" : "EQH"}`,
  H28: (p) => {
    const level = p.level === "zone" ? `зоны ${htf(p.tf)} ${num(p.from)}–${num(p.to)} (сила ${num(p.s, 0)})` : `${htf(p.tf)} ${p.level} ${num(p.from)}`;
    return Number(p.beyond) > DEFAULTS.screener.pumpLevels.pastPct ? `Памп ${p.symbol} выше ${level} на ${num(p.beyond, 1)}%` : `Памп ${p.symbol} дошёл до ${level}`;
  },
};

export const hintText = (ruleId: HintRuleId, payload: HintPayload): string => TEXTS[ruleId](payload);
