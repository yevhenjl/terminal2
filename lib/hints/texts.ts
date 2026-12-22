import type { HintPayload, HintRuleId } from "./rules";

/** Digits as the exchange writes them: no grouping, no exponent for a price like 0.00000123. */
const num = (value: number | string | undefined, maximumFractionDigits = 12): string =>
  typeof value === "number" ? value.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits }) : (value ?? "—");

/** Russian texts of the hints (PRD §11.3), at most 80 characters each; the numbers come from the rule's payload. */
const TEXTS: Record<HintRuleId, (p: HintPayload) => string> = {
  H01: (p) => `Внимание! Возможен пробой вверх (${num(p.level)}, ${num(p.dist, 2)}%)`,
  H02: (p) => `Внимание! Возможен пробой вниз (${num(p.level)}, ${num(p.dist, 2)}%)`,
  H03: (p) => `Пробой подтверждён объёмом ×${num(p.rvol, 1)}`,
  H04: (p) => `Ложный пробой ${num(p.level)}, осторожно с входом`,
  H05: (p) => `Импульс ${typeof p.pct === "number" && p.pct > 0 ? "+" : ""}${num(p.pct, 1)}% за 5 мин, риск отката`,
  H16: () => "Данные устарели, не принимайте решений",
};

export const hintText = (ruleId: HintRuleId, payload: HintPayload): string => TEXTS[ruleId](payload);
