# 43: Backtest: Hints, ratingTop, execution variants and baseline

**What to build:** Extend the backtest to the remaining event types and comparison tools: rule Hints that have history (H06, H07, H11, H13, H19 disabled; H21/H22 included), `ratingTop` (top-N SR at each moment, with unavailable SR parts disabled and renormalised), execution variants taker/taker and maker entry (entry only if price returns within 3 × 1m), the barrier grid (k_tp {1, 1.5, 2}, k_sl {0.75, 1}, T {6, 12, 24}), and the random-Universe-symbol baseline with the same d.

PRD: §12.2 (disabled parts), §12.3 variants and grid, baseline. Original task: T20 (part).

**Blocked by:** 41 Backtest engine and API (Impulse, Breakout); 28 SR wired through the screener; 31 Server rule Hints; 33 Chart Hints

**Status:** resolved

- [x] Report shows each event type vs. baseline and lists disabled rules/components
- [x] Maker-entry fills unit-tested

## Comments

- 2026-12-23 · Done on branch `claude/project-thread-9iuryp`. `lib/backtest/`: `hint-replay.ts` and `hint-sides.ts` (rule Hints), `rating-top.ts`, `baseline.ts`, `compare.ts` (errors), the grid and the maker entry in `barriers.ts`; the page has the comparison and the grid. Checked on real archives in the cloud: 30 coins × 120 days, results in README «Что показал прогон». Decisions are in `DECISIONS.md`.
