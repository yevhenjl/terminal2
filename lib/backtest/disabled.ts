import type { BacktestParams, BacktestReport } from "@/lib/types";

/** What history does not have for the events of a run, for its report (PRD §12.2). */
export function disabledFor({ events }: Pick<BacktestParams, "events">): BacktestReport["disabled"] {
  const hint = events.includes("hint");
  const rating = events.includes("ratingTop");
  const reversal = events.includes("reversal");
  const strength = events.includes("breakout15m") || rating;
  return [
    { component: "Стакан", effect: `Уровней стакана в архиве нет: глубина на исполнение не влияет${hint ? ", подсказки H06, H07, H13 и H29 отключены" : ""}` },
    { component: "Ликвидации", effect: `Истории ликвидаций нет${hint ? ": подсказка H11 отключена" : ", каскадов в прогоне не бывает"}` },
    { component: "Спред", effect: `Истории спреда нет: проскальзывание одно для всех монет, из параметров запуска${hint ? "; подсказка H19 отключена" : ""}` },
    ...(strength || hint || reversal ? [{
      component: "OI Bybit", effect: "OI только с Binance, точка раз в 5 минут; за дни без metrics "
        + [strength && "сила пробоя считается без OI", hint && "нет подсказок H09, H10 и H14", rating && "в SR нет компонента «деньги»", reversal && "в оценке E нет OI"].filter(Boolean).join(", "),
    }] : []),
    ...(hint ? [
      { component: "Funding подсказок", effect: "Ставки funding не загружаются: H18 отключена, H14 работает только по отношению long/short" },
      { component: "H16", effect: "Подсказка об устаревших данных: на истории данные не устаревают" },
      { component: "H01–H03, H05", effect: "Отдельно не считаются: это события «Готовится», «Подтверждён» и «Импульс»" },
      { component: "H28", effect: "Не считается: памп у 4ч уровня не говорит, в какую сторону торговать" },
      { component: "H33", effect: "Не считается: ход на 10% за час не говорит, в какую сторону торговать" },
      { component: "H34", effect: "Не считается: у входа своё правило выхода; его проверка в .scratch/btc-fall/RESULTS.md" },
      { component: "H30", effect: "Не считается: возврат к наклонной не говорит, в какую сторону торговать" },
      { component: "H31, H32", effect: "Не считаются: слой «Структура» только отмечает снятие и слом, сторону сделки не называет" },
      { component: "H23–H25", effect: "Отдельно не считаются: H24 это событие «Разворот», у H23 и H25 нет своей сделки" },
    ] : []),
    ...(rating ? [
      { component: "SR: стоимость входа", effect: "Без спреда нет компонента «стоимость входа» и фильтра по спреду; веса остальных пересчитаны до 100" },
      { component: "SR: funding", effect: "Ставки funding не загружаются: нет штрафов «толпа» и «списание funding»" },
      { component: "SR: разворот", effect: "Сторона из плана разворота не учитывается" },
    ] : []),
    ...(reversal ? [
      { component: "E: ликвидации", effect: "Без истории ликвидаций их компонент всегда 0, как вживую без каскада; вживую каскад поднимет E, и триггеров будет немного больше" },
      { component: "E: funding", effect: "Ставки funding не загружаются: компонент «OI и funding» есть, только когда OI не вырос" },
      { component: "План: спред", effect: "Издержки в плане разворота посчитаны без спреда" },
    ] : []),
  ];
}
