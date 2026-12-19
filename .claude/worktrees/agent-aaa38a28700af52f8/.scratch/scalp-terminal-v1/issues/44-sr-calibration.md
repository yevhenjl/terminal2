# 44: SR calibration

**What to build:** Make the Scalp Rating earn its weights. Calibration by SR decile (hit rate and expectancy in R after costs), walk-forward coordinate search over weights (step 5, sum 100; train 30 d, test 7 d, shift 7 d; ≥ 200 events per cell; in-sample vs. out-of-sample side by side, > 30% gap warned), choosing Direction Mode momentum vs. meanReversion by out-of-sample expectancy. Proposed weights and mode are saved to settings only after the user confirms on `/backtest`. Once applied, `calibrated` is true, «не откалиброван» disappears and the Top tab's «ожидание» column shows decile expectancy and success rate.

PRD: §12.4, §10.6 step 2 and step 5 columns. Glossary: Direction Mode. Original task: T20 (part).

**Blocked by:** 42 Backtest page; 43 Backtest: Hints, ratingTop, execution variants and baseline

**Status:** ready-for-agent

- [ ] Walk-forward windows and coordinate search unit-tested on synthetic data
- [ ] Nothing changes in settings without user confirmation
- [ ] Report states whether deciles are monotonic and top deciles positive
