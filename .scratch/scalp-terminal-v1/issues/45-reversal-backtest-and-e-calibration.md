# 45: Reversal backtest and E calibration

**What to build:** Backtest `reversal` events with their real Trade Plan as barriers (entry, SL, TP1, 6-bar time stop; partial exits TP2/TP3 as a report variant), both execution variants, baseline; liquidation component disabled on history. Report by E decile, long and short separately, expectancy in R after costs, in-sample vs. out-of-sample. Weight search for `reversal.weights` (objective: expectancy of E ≥ 60 with Trigger), applied after user confirmation. The plan card's history line («TP1 раньше SL в 58% (n = 214), ожидание +0,12R») and H24 severity (critical only once expectancy > 0) come from the latest run.

PRD: §10.7 «Проверка бэктестом», §12.3 reversal, §12.4. Original task: T29.

**Blocked by:** 44 SR calibration; 37 Reversal Setup engine (server only)

**Status:** resolved

- [x] E-decile report with expectancy in R after costs, IS and OOS side by side
- [x] Plan card history line and H24 severity reflect the latest run

## Notes from ticket 43

- `Baseline` and `compare` take any `Outcomes`; a plan with its own barriers needs its own simulator, and the baseline then has to use the same distances in ATR₅ on the other coins.
- `HINT_SIDES` leaves out H23–H25; `disabled.ts` says they come with this ticket.

## Notes from ticket 44

- `lib/backtest/calibration.ts` has what the search over E needs: `walkForward`, the search by steps of 5, `judgeDeciles`, `Stats` with R before and after costs. Its table is made for one rating per coin and 5m open; reversal events are far fewer, so check the 200 events per cell first.
- Show R before costs here too: on SR the search with costs alone looked like a gain of 0.09 R that was all volatility.

## Comments

- 2026-12-23 · Done on branch `claude/project-thread-6fi3z9`. `reversal-replay.ts` (the live tracker over history), `plan-trade.ts` and `plan-market.ts` (a trade by its plan, the baseline), `break-table.ts`, `reversal-calibration.ts` and `reversal-study.ts` in `lib/backtest`; «Развороты» on `/backtest`; `plan-history.ts` and `history` / `calibrated` of the Reversal rows for the card and H24; setting `reversalWeights`. Result on real archives (50 coins × 173 days, README «Что показал бэктест разворотов»): no edge before costs, about −0.23 R after them for either side, entry and exit; E does not predict, so no weights are applied and H24 stays `info`. Decisions are in `DECISIONS.md`.
- 2026-12-23 · Independent review: 6 findings, all fixed in the same PR; the run was repeated with liquidations as a known 0 in E (6 560 Triggers instead of 10 225, the same result).
