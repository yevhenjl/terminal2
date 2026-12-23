"use client";

import { paramsText, symbolsText } from "@/lib/backtest/view";
import { formatCrosshairTime } from "@/lib/chart/time-format";
import type { BacktestRunSummary } from "@/lib/types";

const outcome = ({ status, n }: BacktestRunSummary): string =>
  status === "done" ? `сделок: ${n}` : status === "error" ? "не закончен" : "идёт";

/** The latest runs, newest first; a click shows one. */
export function RunList({ runs, active, onOpen }: { runs: BacktestRunSummary[] | null; active: string | null; onOpen: (runId: string) => void }) {
  if (!runs || runs.length === 0) return null;
  return (
    <section aria-label="Последние прогоны">
      <h2 className="mb-1 text-xs text-muted-foreground">Последние прогоны</h2>
      <ul className="-mx-2">
        {runs.map((run) => (
          <li key={run.runId}>
            <button
              type="button" onClick={() => onOpen(run.runId)} aria-current={run.runId === active ? "true" : undefined} title={run.error}
              className={`flex w-full flex-col gap-0.5 rounded px-2 py-1.5 text-left text-xs hover:bg-muted/60 ${run.runId === active ? "bg-accent" : ""}`}
              data-testid="run-row" data-run={run.runId} data-status={run.status}
            >
              <span className="flex justify-between gap-2">
                <span className="truncate font-medium">{symbolsText(run.params.symbols)}</span>
                <time className="shrink-0 font-mono text-muted-foreground tabular-nums">{formatCrosshairTime(run.createdTs / 1000)}</time>
              </span>
              <span className="flex justify-between gap-2 text-muted-foreground">
                <span className="truncate">{paramsText(run.params)}</span>
                <span className={`shrink-0 ${run.status === "error" ? "text-yellow-500" : ""}`}>{outcome(run)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
