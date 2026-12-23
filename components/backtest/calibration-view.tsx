import { ApplyWeights } from "@/components/backtest/apply-weights";
import { day, Deciles, signed, statsRow, Table, type Row } from "@/components/backtest/stats-table";
import { COMPONENT_KEYS } from "@/lib/rating/score";
import type { BacktestReport, RatingCalibration } from "@/lib/types";

const MODE: Record<RatingCalibration["directionMode"], string> = { momentum: "инерция", meanReversion: "откат" };
const WEIGHT: Record<(typeof COMPONENT_KEYS)[number], string> = {
  eff: "Направл.", cost: "Вход", act: "Активн.", setup: "Сигнал", liq: "Ликвидн.", vol: "Волат.", flow: "Поток", ind: "Своё движ.",
};
/** What the walk-forward says of the weights it proposes (PRD §12.4), in words. */
export function calibrationReasons({ verdict, gainR, gainSeR }: Pick<RatingCalibration, "verdict" | "gainR" | "gainSeR">): string[] {
  const worse = gainSeR !== null && gainR < -2 * gainSeR;
  return [
    ...(verdict.monotonic ? [] : ["успех и средний R не растут от дециля к децилю"]),
    ...(verdict.topPositive ? [] : ["верхний дециль не зарабатывает после издержек"]),
    ...(verdict.better ? [] : [
      gainSeR === null ? "слишком мало дней, чтобы сравнить с весами прогона"
        : worse ? "топ рейтинга хуже, чем с весами прогона" : "топ рейтинга не лучше, чем с весами прогона: разница в пределах ошибки",
    ]),
  ];
}

/** The calibration of the rating's weights (PRD §12.4): what it proposes, how that held on the weeks it had not seen, the deciles. */
export function CalibrationView({ result, applied, onApplied }: {
  result: BacktestReport & { rating: RatingCalibration };
  /** The settings hold this very calibration. */
  applied: boolean;
  onApplied: () => void;
}) {
  const c = result.rating;
  const { topN } = result.params;
  const reasons = calibrationReasons(c);
  return (
    <section className="flex flex-col gap-3 rounded-md border border-border p-3" data-testid="calibration">
      <h3 className="text-sm font-semibold">Подбор весов рейтинга</h3>
      <div className="flex flex-col gap-1 text-xs" data-testid="calibration-verdict">
        <p className={c.passed ? "text-emerald-400" : "text-yellow-500"}>
          {c.passed ? "Подбор прошёл проверку: на неделях, которых веса не видели, они лучше весов прогона и верхний дециль зарабатывает." : `Применять подобранные веса не стоит: ${reasons.join("; ")}.`}
        </p>
        <p className="text-muted-foreground">
          Децили {c.verdict.monotonic ? "растут" : "не растут"}, верхний дециль {c.verdict.topPositive ? "в плюсе" : "не в плюсе"}. Топ-{topN} с подобранными весами: {signed(c.inSampleR)} R на обучении, {signed(c.outOfSampleR)} R на проверке. Разница с весами прогона: {signed(c.gainR)}{c.gainSeR !== null && ` ± ${(2 * c.gainSeR).toFixed(2)}`} R.
        </p>
        {c.verdict.overfit && <p className="text-yellow-500" data-testid="calibration-overfit">На проверке хуже, чем на обучении, больше чем на 30%: веса подогнаны под прошлое.</p>}
      </div>
      {c.passed && <ApplyWeights runId={result.runId} of="rating" applied={applied} onApplied={onApplied} />}

      <Table
        testId="calibration-modes" title={`Топ-${topN} рейтинга на неделях проверки`}
        head={["", "Сделок", "Успех", "R после издержек", "R до издержек"]}
        rows={c.modes.flatMap((m) => ([
          ["веса прогона", m.current], ["подобранные", m.fitted], ["подобранные по R до издержек", m.grossFitted], ["все монеты с рейтингом", m.random],
        ] as const).map(([label, stats]) => statsRow(`${MODE[m.directionMode]}: ${label}`, stats)))}
        note="Инерция: вход в сторону движения за час, откат: против него. Если до издержек все строки около нуля, рейтинг не угадывает направление, а только выбирает монеты, где издержки меньше в долях стопа."
      />

      <Table
        testId="calibration-weights" title="Веса"
        head={["", ...COMPONENT_KEYS.map((key) => WEIGHT[key]), "Обучение, R", "Проверка, R"]}
        rows={[
          weightsRow(`Прогон (${MODE[c.current.directionMode]})`, c.current.weights),
          weightsRow(`Предложение (${MODE[c.directionMode]})`, c.weights),
          ...c.windows.map((w) => weightsRow(`${day(w.from)}–${day(w.to - 1)}`, w.weights, signed(w.inSampleR), signed(w.outOfSampleR))),
        ]}
        note="Предложение подобрано по последним 30 дням, направление выбрано по неделям проверки. Ниже веса для каждой недели проверки: если они сильно меняются, устойчивой связи нет. «Вход» не подбирается: истории спреда нет."
      />

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Deciles score="SR" counted="Снимков" title="Децили SR: подобранные веса" rows={c.deciles} />
        <Deciles score="SR" counted="Снимков" title="Децили SR: веса прогона" rows={c.currentDeciles} />
      </div>
    </section>
  );
}

const weightsRow = (label: string, weights: RatingCalibration["weights"], trained = "", tested = ""): Row =>
  ({ key: label, cells: [...COMPONENT_KEYS.map((key) => weights[key]), trained, tested] });
