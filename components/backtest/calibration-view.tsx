"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { applyCalibration } from "@/lib/backtest/client";
import { margin } from "@/lib/backtest/view";
import { COMPONENT_KEYS } from "@/lib/rating/score";
import type { BacktestDecile, BacktestReport, RatingCalibration, RatingCalibrationStats } from "@/lib/types";

const CELL = "px-2 py-1 text-right font-mono tabular-nums whitespace-nowrap";
const HEAD = "px-2 py-1 text-right font-normal";
const FIRST = "px-2 py-1 text-left font-normal";
const MODE: Record<RatingCalibration["directionMode"], string> = { momentum: "инерция", meanReversion: "откат" };
const WEIGHT: Record<(typeof COMPONENT_KEYS)[number], string> = {
  eff: "Направл.", cost: "Вход", act: "Активн.", setup: "Сигнал", liq: "Ликвидн.", vol: "Волат.", flow: "Поток", ind: "Своё движ.",
};
/** «+0.05», «-0.31»; what rounds to nothing has no sign. */
const signed = (x: number) => {
  const text = Math.abs(x).toFixed(2);
  return Number(text) === 0 ? text : `${x > 0 ? "+" : "-"}${text}`;
};
const pct = (share: number) => `${(share * 100).toFixed(1)}%`;
const day = (t: number) => new Date(t).toISOString().slice(5, 10).split("-").reverse().join(".");

/** An average with its error; coloured only when it is larger than that. */
function Average({ x, se }: { x: number; se: number | null }) {
  const m = margin(se);
  const tone = m === null || Math.abs(x) <= m ? "" : x > 0 ? "text-emerald-400" : "text-red-400";
  return <span className={tone}>{signed(x)}{m !== null && <span className="ml-1 text-[10px] text-muted-foreground">±{m.toFixed(2)}</span>}</span>;
}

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
      {c.passed && <Apply runId={result.runId} applied={applied} onApplied={onApplied} />}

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
        <Deciles title="Децили SR: подобранные веса" rows={c.deciles} />
        <Deciles title="Децили SR: веса прогона" rows={c.currentDeciles} />
      </div>
    </section>
  );
}

/** The settings change only here, and only after a second press. */
function Apply({ runId, applied, onApplied }: { runId: string; applied: boolean; onApplied: () => void }) {
  const [state, setState] = useState<"idle" | "asked" | "saving">("idle");
  const [error, setError] = useState<string | null>(null);
  if (applied) return <p className="text-xs text-muted-foreground" data-testid="calibration-applied">Эти веса и направление сейчас действуют в рейтинге.</p>;
  const apply = async () => {
    setState("saving");
    setError(null);
    try {
      await applyCalibration(runId);
      onApplied();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setState("idle");
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {state === "idle" ? <Button size="sm" onClick={() => setState("asked")}>Применить веса и направление</Button> : (
        <>
          <span>Заменить веса и направление рейтинга в настройках?</span>
          <Button size="sm" disabled={state === "saving"} onClick={() => void apply()}>Заменить</Button>
          <Button size="sm" variant="outline" disabled={state === "saving"} onClick={() => setState("idle")}>Отмена</Button>
        </>
      )}
      {error && <span role="alert" className="text-red-400" data-testid="calibration-error">Не применено: {error}</span>}
    </div>
  );
}

type Row = { key: string; cells: ReactNode[] };
const statsRow = (label: string, s: RatingCalibrationStats): Row => ({
  key: label, cells: s.n === 0 ? [0, "—", "—", "—"] : [s.n, pct(s.hitRate), <Average key="net" x={s.avgR} se={s.seR} />, <Average key="gross" x={s.grossR} se={s.grossSeR} />],
});
const weightsRow = (label: string, weights: RatingCalibration["weights"], trained = "", tested = ""): Row =>
  ({ key: label, cells: [...COMPONENT_KEYS.map((key) => weights[key]), trained, tested] });

function Table({ testId, title, head, rows, note }: { testId: string; title: string; head: string[]; rows: Row[]; note?: string }) {
  return (
    <div data-testid={testId}>
      <h4 className="text-xs font-medium">{title}</h4>
      <table className="mt-1 w-full max-w-4xl text-xs">
        <thead className="text-muted-foreground">
          <tr className="border-b border-border">{head.map((label, i) => <th key={i} className={i === 0 ? FIRST : HEAD}>{label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map(({ key, cells }) => (
            <tr key={key} className="border-b border-border/50">
              <th className={FIRST}>{key}</th>
              {cells.map((cell, i) => <td key={i} className={CELL}>{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {note && <p className="mt-1 max-w-4xl text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

const Deciles = ({ title, rows }: { title: string; rows: readonly BacktestDecile[] }) => (
  <Table
    testId="calibration-deciles" title={title} head={["Дециль", "SR", "Снимков", "Успех", "R после издержек", "R до издержек"]}
    rows={rows.map((d) => ({
      key: String(d.decile),
      cells: [`${Math.round(d.from)}–${Math.round(d.to)}`, d.n, pct(d.hitRate), <Average key="net" x={d.expectancyR} se={d.seR} />, <Average key="gross" x={d.grossR} se={d.grossSeR} />],
    }))}
  />
);
