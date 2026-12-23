# 41: Backtest engine and API (Impulse, Breakout)

**What to build:** A deterministic backtest of Impulse and Breakout Signals using the same pure functions as live mode. Runs in `worker_threads` (one run at a time), replays 1m candles aggregated to 5m/15m/1h, enters at the next 5m open, triple barrier k_tp / k_sl × ATR₅ and T bars, worst case when both barriers hit in one 1m candle, taker fees and slippage. Metrics per event type after costs: n, hit rate vs. break-even p*, avg R, expectancy, profit factor, max drawdown in R, time in trade. `backtest_runs` / `backtest_trades` (migrations here); `POST /api/backtest` → runId, `GET /api/backtest/{runId}`, `GET /api/backtest/{runId}/stream` SSE progress; `bun run backtest -- --symbols … --days …` uses the same engine. Disabled components (no book, no liquidations) listed in the report.

PRD: §12.2, §12.3 (base barriers), §12.4 metrics, §12.5 API. Original task: T20 (part).

**Blocked by:** 40 Historical archive loader; 12 Breakout 15m end-to-end

**Status:** resolved

- [x] 10 symbols × 30 days on 1m finishes ≤ 2 min on 4 cores
- [x] Same params → identical results
- [x] Live and backtest produce the same Signals on the same candles

## Comments

- 2026-12-23 · Done on branch `claude/project-thread-b8hj9a`. `lib/backtest/`: `replay.ts` (the live state machines over 1m candles), `barriers.ts`, `metrics.ts`, `session.ts` + `worker.ts` (the thread), `run.ts` (one run), `runner.ts` + `store.ts` (the server's, migration 8), `scripts/backtest.ts`. 10 symbols × 30 days on real archives in the cloud (4 cores): 30 s with the download, 7–9 s from the cache; two runs gave byte-identical results, the same under bun and in the production server. Live against backtest: `replay.test.ts` compares every journal line of the whole `ScreenerEngine` with the replay on three made-up markets. Decisions are in `DECISIONS.md`.
