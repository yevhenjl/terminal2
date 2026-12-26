# 54: 10% within an hour

**What to build:** a second rule beside the Impulse for slow moves: 10% within 60 minutes from 3M of turnover, as a row «1ч» on the Impulse tab and a Hint (H33). Yevhen asked on 2026-12-26 why ME, COLLECT and CATI were told of late, and said yes to the rule.

PRD: §10.2.1, §11.3 (H33). Not part of the original task list.

**Blocked by:** 09 Impulse, 30 Hints

**Status:** resolved

- [x] A row under a mark of its own; hidden behind the Impulse of the same side
- [x] H33 on any chart, silent, once a coin and side in 24 hours, also after a restart
- [x] Not in Telegram by default
- [x] No effect on the rating, Candidates, Reversal Setups, H28, journal and backtest
- [x] The hour is filled at the start
- [x] The engine run on live Binance: FOGO −14% within an hour, no Impulse; the 40 widest coins within 0.4 points of the 1m candles
- [ ] Seen in the terminal itself on live Binance

## Comments

- 2026-12-26 · `lib/screener/hour-move.ts`. The study is in `.scratch/pump-wakeup/`, decisions in `DECISIONS.md`.
