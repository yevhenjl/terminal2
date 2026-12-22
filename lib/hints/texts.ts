import { formatUsdt } from "@/lib/book/bins";
import type { HintPayload, HintRuleId } from "./rules";

/** Digits as the exchange writes them: no grouping, no exponent for a price like 0.00000123. */
const num = (value: number | string | undefined, maximumFractionDigits = 12): string =>
  typeof value === "number" ? value.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits }) : (value ?? "—");

const signed = (value: number | string | undefined, digits: number): string =>
  `${typeof value === "number" && value > 0 ? "+" : ""}${num(value, digits)}`;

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
  H09: () => "OI растёт вместе с ценой, движение поддержано",
  H10: () => "Рост на закрытии шортов (сквиз), импульс может угаснуть",
  H11: (p) => `Каскад ликвидаций ${p.liquidated === "short" ? "шортов" : "лонгов"}: ${formatUsdt(Number(p.usdt))} за минуту`,
  H13: (p) => `Перевес ${p.side === "short" ? "продавцов" : "покупателей"} в стакане ${num(p.pct, 0)}%`,
  H14: (p) => `Толпа в ${p.crowd === "short" ? "шортах" : "лонгах"}, риск выноса`,
  H16: () => "Данные устарели, не принимайте решений",
  H19: (p) => `Спред расширен до ${num(p.bps, 2)} б.п., вход дороже`,
  H20: (p) => `BTC двигается ${signed(p.pct, 1)}%, монета усилит движение`,
};

export const hintText = (ruleId: HintRuleId, payload: HintPayload): string => TEXTS[ruleId](payload);
