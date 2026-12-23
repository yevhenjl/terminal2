# 50: Coins in play

**What to build:** «Монеты в игре», a tab of «Рекомендуемые»: the ten coins with the widest 24h range, with funding beside them and no hint of a side. The range is the feature that best found coins before a big move in the test of 14 pump and dump strategies; Yevhen asked for the list on 2026-12-23.

PRD: §10.8. Not part of the original task list.

**Blocked by:** 27 Scalp Rating (funding of the whole market)

**Status:** resolved

- [x] Range, turnover floor, age and length of the list as in the test
- [x] No column, colour or arrow that hints at a side
- [x] e2e: the list follows the server and a row opens its coin
- [ ] Seen on live Binance (from the Mac: the cloud gets 451)

## Comments

- 2026-12-23 · `lib/in-play/`, `components/recommended/in-play-table.tsx`, SSE `inPlay`. Decisions and the check against the archive are in `DECISIONS.md`.
