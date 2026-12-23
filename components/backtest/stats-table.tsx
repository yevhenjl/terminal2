import type { ReactNode } from "react";
import { margin } from "@/lib/backtest/view";
import type { BacktestDecile, RatingCalibrationStats } from "@/lib/types";

const CELL = "px-2 py-1 text-right font-mono tabular-nums whitespace-nowrap";
const HEAD = "px-2 py-1 text-right font-normal";
const FIRST = "px-2 py-1 text-left font-normal";

/** «+0.05», «-0.31»; what rounds to nothing has no sign. */
export const signed = (x: number) => {
  const text = Math.abs(x).toFixed(2);
  return Number(text) === 0 ? text : `${x > 0 ? "+" : "-"}${text}`;
};
export const pct = (share: number) => `${(share * 100).toFixed(1)}%`;
export const day = (t: number) => new Date(t).toISOString().slice(5, 10).split("-").reverse().join(".");

/** An average with its error; coloured only when it is larger than that. */
export function Average({ x, se }: { x: number; se: number | null }) {
  const m = margin(se);
  const tone = m === null || Math.abs(x) <= m ? "" : x > 0 ? "text-emerald-400" : "text-red-400";
  return <span className={tone}>{signed(x)}{m !== null && <span className="ml-1 text-[10px] text-muted-foreground">±{m.toFixed(2)}</span>}</span>;
}

export type Row = { key: string; cells: ReactNode[] };
export const statsRow = (label: string, s: RatingCalibrationStats): Row => ({
  key: label, cells: s.n === 0 ? [0, "—", "—", "—"] : [s.n, pct(s.hitRate), <Average key="net" x={s.avgR} se={s.seR} />, <Average key="gross" x={s.grossR} se={s.grossSeR} />],
});
export function Table({ testId, title, head, rows, note }: { testId: string; title: string; head: string[]; rows: Row[]; note?: string }) {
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

/** `score`: what the deciles are of; `counted`: what is counted in them. */
export const Deciles = ({ title, score, counted, rows, note }: { title: string; score: "SR" | "E"; counted: string; rows: readonly BacktestDecile[]; note?: string }) => (
  <Table
    testId="calibration-deciles" title={title} note={note} head={["Дециль", score, counted, "Успех", "R после издержек", "R до издержек"]}
    rows={rows.map((d) => ({
      key: String(d.decile),
      cells: [`${Math.round(d.from)}–${Math.round(d.to)}`, d.n, pct(d.hitRate), <Average key="net" x={d.expectancyR} se={d.seR} />, <Average key="gross" x={d.grossR} se={d.grossSeR} />],
    }))}
  />
);
