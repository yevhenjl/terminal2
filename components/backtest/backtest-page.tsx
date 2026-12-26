"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ReportView } from "@/components/backtest/report-view";
import { RunForm } from "@/components/backtest/run-form";
import { RunList } from "@/components/backtest/run-list";
import { Button } from "@/components/ui/button";
import { cancelRun, fetchRuns, startRun, type BacktestStart } from "@/lib/backtest/client";
import { useRun } from "@/lib/backtest/use-run";
import { pageSearch, readPageView, type PageView } from "@/lib/backtest/view";
import { activeCalibration } from "@/lib/rating/calibration";
import { fetchSettings } from "@/lib/settings/client";
import { defaultSettings } from "@/lib/settings/schema";
import type { BacktestRunSummary, Settings } from "@/lib/types";

// The list is asked again after this long: when it failed, or while a run is going that is not the shown one
const LIST_AGAIN_MS = 3000;

const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function BacktestHeader() {
  return (
    <header className="flex h-12 shrink-0 items-center gap-4 border-b border-border px-4">
      {/* a page load, as on the way here: the terminal starts with fresh data */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/" className="text-sm text-muted-foreground hover:text-foreground" data-testid="terminal-link">← Терминал</a>
      <h1 className="text-sm font-semibold">Бэктест</h1>
      <a href="/journal" className="text-sm text-muted-foreground hover:text-foreground">Журнал</a>
    </header>
  );
}

/** `/backtest` (PRD §12.5): the form and the latest runs on the left, the run that is going or its report on the right. */
export function BacktestPage() {
  const params = useSearchParams();
  // The address keeps the run, the filter and the trade that was opened: «Назад» from the chart comes back to them
  const [view, setView] = useState(() => readPageView(params));
  const show = useCallback((patch: Partial<PageView>) => setView((prev) => ({ ...prev, ...patch })), []);
  useEffect(() => { window.history.replaceState(null, "", `/backtest${pageSearch(view)}`); }, [view]);

  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    fetchSettings(abort.signal).then(setSettings, () => { if (!abort.signal.aborted) setSettings(defaultSettings()); });
    return () => abort.abort();
  }, []);
  // the weights that were applied are the settings now; when they do not load, the page just goes on offering them
  const settingsChanged = () => fetchSettings().then(setSettings, () => {});
  const calibration = settings && activeCalibration({
    weights: settings.srWeights, thresholds: settings.srThresholds, takerFeeBps: settings.takerFeeBps, directionMode: settings.directionMode,
    impulseMode: settings.impulseMode,
    calibration: settings.srCalibration,
  });

  const [runs, setRuns] = useState<BacktestRunSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [listError, setListError] = useState<{ text: string } | null>(null);
  const loadRuns = useCallback(() => fetchRuns().then((loaded) => {
    setRuns(loaded);
    setListError(null);
    // nothing chosen: the run that is going, else the latest
    const first = loaded.find((r) => r.status === "running") ?? loaded[0];
    if (first) setView((prev) => (prev.run === null ? { ...prev, run: first.runId } : prev));
  }, (e: unknown) => setListError({ text: text(e) })), []);
  useEffect(() => { void loadRuns(); }, [loadRuns]);

  const run = useRun(view.run);
  const running = run?.result?.status === "running" || run?.result?.status === "queued";

  // The shown run ended after its row was loaded, here or while another one was shown
  const row = runs?.find((r) => r.runId === view.run);
  const rowIsOld = !!row && !!run?.result && row.status !== run.result.status;
  useEffect(() => { if (rowIsOld) void loadRuns(); }, [rowIsOld, loadRuns]);
  useEffect(() => {
    if (!listError && !runs?.some((r) => r.status === "running" && r.runId !== view.run)) return;
    const timer = setTimeout(() => void loadRuns(), LIST_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [listError, runs, view.run, loadRuns]);

  // The form starts from the run that was opened; one that the trader starts leaves it as typed. A run too old for the list
  // brings its parameters itself
  const [form, setForm] = useState(0);
  const [formShown, setFormShown] = useState(false);
  if (!formShown && settings && runs && (view.run === null || row || run?.result !== undefined || run?.error)) setFormShown(true);
  const last = row?.params ?? run?.result?.params ?? runs?.[0]?.params ?? null;
  const pick = (runId: string) => {
    if (runId !== view.run) setForm((n) => n + 1);
    open(runId);
  };

  const open = (runId: string) => {
    setError(null);
    setNotice(null);
    if (runId !== view.run) show({ run: runId, event: null, trade: null });
  };
  const start = async (body: BacktestStart) => {
    setError(null);
    try {
      const { runId, busy } = await startRun(body);
      open(runId);
      if (busy) setNotice("Одновременно идёт один прогон. Показан тот, что уже запущен, новый не начат");
      await loadRuns();
    } catch (e) {
      setError(`Прогон не запущен: ${text(e)}`);
    }
  };

  return (
    <div className="flex h-screen min-h-0 w-full flex-col overflow-hidden">
      <BacktestHeader />
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-80 shrink-0 flex-col gap-4 overflow-y-auto border-r border-border p-4" aria-label="Запуск и прогоны">
          {formShown && settings && <RunForm key={form} settings={settings} last={last} busy={running} onStart={start} />}
          <RunList runs={runs} active={view.run} onOpen={pick} />
        </aside>
        <main className="min-w-0 flex-1 overflow-y-auto p-4" aria-label="Результат">
          {error && <p role="alert" className="mb-3 text-sm text-red-400" data-testid="backtest-error">{error}</p>}
          {listError && <p role="alert" className="mb-3 text-sm text-yellow-500" data-testid="backtest-list-failed">Список прогонов не загружен: {listError.text}. Пробую ещё раз…</p>}
          {notice && (running || !run) && <p role="status" className="mb-3 text-sm text-yellow-500" data-testid="backtest-notice">{notice}</p>}
          {view.run === null && runs?.length === 0 && (
            <p className="text-sm text-muted-foreground" data-testid="backtest-empty">
              Прогонов ещё не было. Выберите монеты и период слева и нажмите «Запустить».
            </p>
          )}
          {run?.error && <p className="text-sm text-yellow-500" data-testid="backtest-load-failed">Отчёт не загружен: {run.error}. Пробую ещё раз…</p>}
          {run?.result === null && <p className="text-sm text-muted-foreground" data-testid="backtest-missing">Такого прогона нет в базе.</p>}
          {run && running && <Progress value={run.progress} onCancel={() => cancelRun(run.runId)} />}
          {run?.result?.status === "error" && (
            <p className="text-sm text-yellow-500" data-testid="backtest-failed">Прогон не закончен: {run.result.error ?? "причина неизвестна"}</p>
          )}
          {run?.result?.status === "done" && <ReportView key={run.runId} result={run.result} view={view} calibration={calibration?.runId ?? null} weightsOfE={settings?.reversalWeights?.runId ?? null} onView={show} onCalibrated={() => void settingsChanged()} />}
        </main>
      </div>
    </div>
  );
}

function Progress({ value, onCancel }: { value: number; onCancel: () => Promise<void> }) {
  const [ending, setEnding] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const cancel = async () => {
    setEnding(true);
    setFailed(null);
    await onCancel().catch((e: unknown) => setFailed(text(e)));
    setEnding(false);
  };
  const pct = Math.floor(value * 100);
  return (
    <section className="flex flex-col gap-2" data-testid="backtest-running">
      <div className="flex items-center justify-between text-sm">
        <span>Прогон идёт: {pct}%</span>
        <Button variant="outline" size="sm" disabled={ending} onClick={() => void cancel()}>
          Отменить
        </Button>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Прогресс прогона">
        <div className="h-full rounded-full bg-sky-500 transition-[width]" style={{ width: `${pct}%` }} />
      </div>
      {failed && <p role="alert" className="text-sm text-red-400" data-testid="cancel-failed">Прогон не отменён: {failed}</p>}
      <p className="text-xs text-muted-foreground">
        Первый прогон по новым монетам и дням дольше: история скачивается из архива Binance и остаётся на диске. Страницу можно закрыть, прогон идёт на сервере.
      </p>
    </section>
  );
}
