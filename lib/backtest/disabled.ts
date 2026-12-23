import type { BacktestReport } from "@/lib/types";

/**
 * What history does not have for the Impulse and the Breakout, for the report (PRD §12.2). The Hints, the Scalp Rating and
 * the Reversal Setups add their own lines with their tickets (43, 45).
 */
export const DISABLED: BacktestReport["disabled"] = [
  { component: "Стакан", effect: "Уровней стакана в архиве нет: плотности и дисбаланс не учитываются, глубина на исполнение не влияет" },
  { component: "Ликвидации", effect: "Истории ликвидаций нет: они не учитываются" },
  { component: "Спред", effect: "Истории спреда нет: проскальзывание одно для всех монет, из параметров запуска" },
  { component: "OI Bybit", effect: "OI в силе пробоя только с Binance, точка раз в 5 минут; за дни без metrics сила считается без OI" },
  { component: "Скальп-рейтинг", effect: "SR сигналов не считается (задача 43)" },
];
