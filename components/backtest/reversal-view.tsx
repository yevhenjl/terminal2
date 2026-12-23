import { ApplyWeights } from "@/components/backtest/apply-weights";
import { Average, day, Deciles, signed, statsRow, Table, type Row } from "@/components/backtest/stats-table";
import { DEFAULTS } from "@/config/defaults";
import { EXECUTION } from "@/lib/backtest/view";
import { REVERSAL_COMPONENTS } from "@/lib/reversal/exhaustion";
import { COMPONENT_LABEL } from "@/lib/reversal/labels";
import type { ReversalCalibration, ReversalReport, ReversalVariant, Side } from "@/lib/types";

const MIN_EVENTS = DEFAULTS.backtest.minEvents;
const [TP1, TP2, TP3] = DEFAULTS.reversal.exitSplit;
const SIDES: readonly Side[] = ["short", "long"];
const SIDE: Record<Side, string> = { short: "Шорт", long: "Лонг" };
const EXIT: Record<ReversalVariant["exit"], string> = { tp1: "весь выход на TP1", split: `частями ${TP1}/${TP2}/${TP3}` };
const VARIANT_HEAD = ["", "Сделок", "TP1 раньше SL", "R после издержек", "R до издержек", "Случайная монета, после", "Разница до издержек"];
const nameOf = ({ side, execution, exit }: ReversalVariant) => `${SIDE[side]} ${EXECUTION[execution]}, ${EXIT[exit]}`;

/** The backtest of the Trade Plans (PRD §12.3): every way in and out, what E is worth, and the weights that were tried for it. */
export function ReversalView({ runId, reversal: { variants, deciles, history, tp1BelowCosts, calibration }, applied, onApplied }: {
  runId: string; reversal: ReversalReport;
  /** The settings hold the weights of E of this very run. */
  applied: boolean;
  onApplied: () => void;
}) {
  const all = variants.filter((v) => !v.paying);
  const paying = variants.filter((v) => v.paying && v.stats.n > 0);
  const good = all.filter(({ stats: { n, avgR, seR } }) => n >= MIN_EVENTS && seR !== null && avgR > 2 * seR);
  const enough = all.some(({ stats }) => stats.n >= MIN_EVENTS);
  return (
    <section className="flex flex-col gap-3 rounded-md border border-border p-3" data-testid="reversal-report">
      <h3 className="text-sm font-semibold">Развороты по плану сделки</h3>
      <p className={`text-xs ${good.length > 0 ? "text-emerald-400" : "text-yellow-500"}`} data-testid="reversal-verdict">
        {!enough ? `Сделок меньше ${MIN_EVENTS}: для вывода мало.`
          : good.length === 0 ? "Ни один способ входа и выхода не даёт прибыли, которая была бы больше своей ошибки."
            : `Прибыль больше своей ошибки: ${good.map(nameOf).join("; ")}. Проверьте это на другом периоде.`}
      </p>
      <Table
        testId="reversal-variants" title="Сделки по плану: SL и TP из карточки"
        head={VARIANT_HEAD} rows={all.map((v) => variantRow(nameOf(v), v))}
        note={`Без TP1 за ${DEFAULTS.reversal.timeStopBars} свечей 5m сделка закрывается по рынку. Случайная монета: тот же план в тот же момент на остальных монетах прогона, с теми же расстояниями в ATR₅. Разница до издержек показывает, угадано ли направление: издержки на разных монетах разные.`}
      />
      {(history.short || history.long) && (
        <p className="max-w-4xl text-xs text-muted-foreground" data-testid="reversal-on-card">
          {SIDES.flatMap((side) => (tp1BelowCosts[side] === null ? [] : [`${SIDE[side]}: у ${Math.round(tp1BelowCosts[side] * 100)}% планов до TP1 ближе, чем стоят издержки, и даже взятый тейк даёт убыток.`])).join(" ")}
          {" "}В единицах карточки плана, где риск считается вместе с издержками, вход по рынку даёт: {SIDES.flatMap((side) => {
            const h = history[side];
            return h ? [`${SIDE[side].toLowerCase()} ${signed(h.expectancyR)}${h.seR === null ? "" : ` ± ${(2 * h.seR).toFixed(2)}`} R`] : [];
          }).join(", ")}. Карточка берёт прогон с вашими комиссией, видом импульса и весами E и с обычным проскальзыванием.
        </p>
      )}
      {paying.length > 0 && (
        <Table
          testId="reversal-paying" title="Только планы, которые окупают издержки" head={VARIANT_HEAD}
          rows={paying.map((v) => variantRow(nameOf(v), v))}
          note="На карточке остальных планов стоит «не окупает издержки»."
        />
      )}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {SIDES.map((side) => <Deciles key={side} score="E" counted="Сломов" title={`${SIDE[side]}: децили E`} rows={deciles[side]} />)}
      </div>
      <p className="max-w-4xl text-xs text-muted-foreground">
        В децилях первый слом структуры у каждой вершины или дна, даже если E меньше {DEFAULTS.reversal.exhaustionMin} и триггера не было. Оценка E полезна, если успех и R растут от первого дециля к десятому.
      </p>
      {calibration && <Calibration runId={runId} calibration={calibration} applied={applied} onApplied={onApplied} />}
    </section>
  );
}

function variantRow(key: string, { stats }: ReversalVariant): Row {
  const { baseline } = stats;
  return {
    key, cells: [...statsRow("", stats).cells, baseline ? signed(baseline.avgR) : "—", baseline ? <Average key="edge" x={baseline.grossEdgeR} se={baseline.grossEdgeSeR} /> : "—"],
  };
}

/** What the walk-forward says of the weights of E that it proposes (PRD §12.4), in words. */
export function reversalReasons({ verdict, gainR, gainSeR }: Pick<ReversalCalibration, "verdict" | "gainR" | "gainSeR">): string[] {
  return [
    ...(verdict.monotonic ? [] : ["успех и средний R не растут от дециля к децилю"]),
    ...(verdict.positive ? [] : [`сделки с E от ${DEFAULTS.reversal.exhaustionMin} не зарабатывают после издержек`]),
    ...(verdict.better ? [] : [
      gainSeR === null ? "слишком мало дней, чтобы сравнить с весами прогона"
        : gainR < -2 * gainSeR ? "результат хуже, чем с весами прогона" : "результат не лучше, чем с весами прогона: разница в пределах ошибки",
    ]),
  ];
}

function Calibration({ runId, calibration: c, applied, onApplied }: { runId: string; calibration: ReversalCalibration; applied: boolean; onApplied: () => void }) {
  return (
    <div className="flex flex-col gap-3 border-t border-border pt-3" data-testid="reversal-calibration">
      <h3 className="text-sm font-semibold">Подбор весов оценки истощения E</h3>
      <div className="flex flex-col gap-1 text-xs" data-testid="reversal-calibration-verdict">
        <p className={c.passed ? "text-emerald-400" : "text-yellow-500"}>
          {c.passed ? "Подбор прошёл проверку: на неделях, которых веса не видели, сделки с ними зарабатывают и лучше, чем с весами прогона."
            : `Применять подобранные веса не стоит: ${reversalReasons(c).join("; ")}.`}
        </p>
        <p className="text-muted-foreground">
          С подобранными весами: {signed(c.inSample.avgR)} R на обучении, {signed(c.fitted.avgR)} R на проверке. Разница с весами прогона: {signed(c.gainR)}{c.gainSeR !== null && ` ± ${(2 * c.gainSeR).toFixed(2)}`} R.
        </p>
        {c.verdict.overfit && <p className="text-yellow-500">На проверке хуже, чем на обучении, больше чем на 30%: веса подогнаны под прошлое.</p>}
      </div>
      {c.passed && <ApplyWeights runId={runId} of="reversal" applied={applied} onApplied={onApplied} />}
      <Table
        testId="reversal-calibration-stats" title="Сделки на неделях проверки"
        head={["", "Сделок", "TP1 раньше SL", "R после издержек", "R до издержек"]}
        rows={[
          statsRow("веса прогона", c.current), statsRow("подобранные", c.fitted), statsRow("подобранные по R до издержек", c.grossFitted), statsRow("все сломы структуры, при любом E", c.any),
        ]}
        note="Вход по рынку, весь выход на TP1. Если до издержек все строки около нуля, веса не отличают удачный разворот от неудачного."
      />
      <Table
        testId="reversal-calibration-weights" title="Веса"
        head={["", ...REVERSAL_COMPONENTS.map((key) => COMPONENT_LABEL[key]), "Обучение, R", "Проверка, R"]}
        rows={[
          weightsRow("Прогон", c.currentWeights), weightsRow("Предложение", c.weights),
          ...c.windows.map((w) => weightsRow(`${day(w.from)}–${day(w.to - 1)}`, w.weights, signed(w.inSampleR), signed(w.outOfSampleR))),
        ]}
        note="Предложение подобрано по последним 30 дням. Ниже веса для каждой недели проверки: если они сильно меняются, устойчивой связи нет. «Ликвидации» не подбираются: их истории нет."
      />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Deciles score="E" counted="Сломов" title="Децили E: обучение" rows={c.inSampleDeciles} note="Периоды обучения перекрываются, поэтому один слом считается там несколько раз." />
        <Deciles score="E" counted="Сломов" title="Децили E: проверка" rows={c.deciles} />
      </div>
    </div>
  );
}

const weightsRow = (label: string, weights: ReversalCalibration["weights"], trained = "", tested = ""): Row =>
  ({ key: label, cells: [...REVERSAL_COMPONENTS.map((key) => weights[key]), trained, tested] });
