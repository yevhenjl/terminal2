# 44: SR calibration

**What to build:** Make the Scalp Rating earn its weights. Calibration by SR decile (hit rate and expectancy in R after costs), walk-forward coordinate search over weights (step 5, sum 100; train 30 d, test 7 d, shift 7 d; ≥ 200 events per cell; in-sample vs. out-of-sample side by side, > 30% gap warned), choosing Direction Mode momentum vs. meanReversion by out-of-sample expectancy. Proposed weights and mode are saved to settings only after the user confirms on `/backtest`. Once applied, `calibrated` is true, «не откалиброван» disappears and the Top tab's «ожидание» column shows decile expectancy and success rate.

PRD: §12.4, §10.6 step 2 and step 5 columns. Glossary: Direction Mode. Original task: T20 (part).

**Blocked by:** 42 Backtest page; 43 Backtest: Hints, ratingTop, execution variants and baseline

**Status:** resolved

- [x] Walk-forward windows and coordinate search unit-tested on synthetic data
- [x] Nothing changes in settings without user confirmation
- [x] Report states whether deciles are monotonic and top deciles positive

## Notes from ticket 43

- SR reaches the backtest through `params.rating` (weights, thresholds, Direction Mode) and `rateSymbol`; `SymbolRating` gives it at every 5m open for every coin of the Universe, `TopLists` keeps the first N. The deciles need all of the ratings, not only the top.
- Before costs every event type is close to 0 R on 30 coins × 120 days: 13 of 17 within their error, the others off by 0.04 R at most («Пробой» −0.04, H12 −0.03, H14 +0.03, H08 +0.01). The top beats a random coin by 0.22 R only because it holds coins with a larger ATR, where costs are smaller in R. An objective in R after costs will therefore reward volatility alone: show the result without costs next to it (`feeBps`, `makerFeeBps` and `slippageBps` 0).
- Errors: use `DailyMean` (`compare.ts`). Neighbouring snapshots of the rating are nearly the same trade.

## Comments

- 2026-12-23 · Done on branch `claude/project-thread-r14act`. `lib/backtest/calibration.ts` (snapshots, search, walk-forward, deciles), `apply-calibration.ts` and `POST /api/backtest/{runId}/calibration`, the section on `/backtest`, `srCalibration` in the settings and `calibrated` / «Ожид.» in the live rating. Result on real archives (60 coins × 173 days, README «Что показал подбор весов»): no weights and neither Direction Mode predict the direction, the search only finds volatile coins with smaller costs in R, so nothing is applied and SR stays «не откалиброван». Decisions are in `DECISIONS.md`.
