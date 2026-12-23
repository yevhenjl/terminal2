import type { BacktestParams, BacktestReport } from "@/lib/types";

/** What history does not have for the events of a run, for its report (PRD §12.2). The Reversal Setups add theirs with ticket 45. */
export function disabledFor({ events }: Pick<BacktestParams, "events">): BacktestReport["disabled"] {
  const hint = events.includes("hint");
  const rating = events.includes("ratingTop");
  const strength = events.includes("breakout15m") || rating;
  return [
    { component: "Стакан", effect: `Уровней стакана в архиве нет: глубина на исполнение не влияет${hint ? ", подсказки H06, H07 и H13 отключены" : ""}` },
    { component: "Ликвидации", effect: `Истории ликвидаций нет${hint ? ": подсказка H11 отключена" : ", они не учитываются"}` },
    { component: "Спред", effect: `Истории спреда нет: проскальзывание одно для всех монет, из параметров запуска${hint ? "; подсказка H19 отключена" : ""}` },
    ...(strength || hint ? [{
      component: "OI Bybit", effect: "OI только с Binance, точка раз в 5 минут; за дни без metrics "
        + [strength && "сила пробоя считается без OI", hint && "нет подсказок H09, H10 и H14", rating && "в SR нет компонента «деньги»"].filter(Boolean).join(", "),
    }] : []),
    ...(hint ? [
      { component: "Funding подсказок", effect: "Ставки funding не загружаются: H18 отключена, H14 работает только по отношению long/short" },
      { component: "H16", effect: "Подсказка об устаревших данных: на истории данные не устаревают" },
      { component: "H01–H03, H05", effect: "Отдельно не считаются: это события «Готовится», «Подтверждён» и «Импульс»" },
      { component: "H23–H25", effect: "Подсказки плана разворота считаются вместе с ним (задача 45)" },
    ] : []),
    ...(rating ? [
      { component: "SR: стоимость входа", effect: "Без спреда нет компонента «стоимость входа» и фильтра по спреду; веса остальных пересчитаны до 100" },
      { component: "SR: funding", effect: "Ставки funding не загружаются: нет штрафов «толпа» и «списание funding»" },
      { component: "SR: разворот", effect: "Сторона из плана разворота не учитывается (задача 45)" },
    ] : []),
  ];
}
