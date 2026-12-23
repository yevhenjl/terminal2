# 42: Backtest page

**What to build:** `/backtest` page linked from the header: form (symbols or «топ-50 по объёму», period, TF, event types, k_tp, k_sl, T, fee), «Запустить», progress bar from the SSE stream, metrics table, R curve chart, calibration-by-decile table, trades list where a click opens the terminal at the signal moment.

PRD: §12.5, §4 «Ссылка Бэктест». Original task: T20 (part).

**Blocked by:** 41 Backtest engine and API (Impulse, Breakout)

**Status:** resolved

- [x] e2e: run on fixture data shows progress then results
- [x] Trade row click opens the chart at that time

## Notes from ticket 41

- The engine has no way to cancel a run and no list of the latest runs. The page needs both: a `DELETE /api/backtest/{runId}` that ends the worker, and a list read from `backtest_runs`. Without the list a reload of the page loses the run.
- The timeframe is fixed (entry on 5m, the path on 1m), the API has no parameter for it. Leave TF out of the form.
- `?trades=1` gives the trades in the order of entry, `maxDdR` is counted in the order of exit. Sort by `exitTs` for the R curve, or its drawdown will not match the table.
- «Нужно %» (`breakEvenHitRate`) is comparable with the hit rate only while few trades time out. Colour a row by its average R, not by hit rate against p*.
- A second run gets 409 with the `runId` of the first: the page can show that one's progress.

## Comments

- 2026-12-23 · Done on branch `claude/project-thread-fruthe`. `app/backtest/page.tsx`, `components/backtest/`, `lib/backtest/view.ts` (what the page works out), `client.ts`, `use-run.ts`; `GET /api/backtest` and `DELETE /api/backtest/{runId}`; `lib/chart/moment.ts` and `CandleFeed.loadOlder(until)` for the way from a trade to the chart. Both criteria are in `e2e/backtest.spec.ts`. Checked on real archives in the cloud: 10 symbols × 30 days, 6018 trades. Decisions are in `DECISIONS.md`.
