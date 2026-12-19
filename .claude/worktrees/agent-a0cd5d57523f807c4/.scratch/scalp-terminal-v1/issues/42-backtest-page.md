# 42: Backtest page

**What to build:** `/backtest` page linked from the header: form (symbols or «топ-50 по объёму», period, TF, event types, k_tp, k_sl, T, fee), «Запустить», progress bar from the SSE stream, metrics table, R curve chart, calibration-by-decile table, trades list where a click opens the terminal at the signal moment.

PRD: §12.5, §4 «Ссылка Бэктест». Original task: T20 (part).

**Blocked by:** 41 Backtest engine and API (Impulse, Breakout)

**Status:** ready-for-agent

- [ ] e2e: run on fixture data shows progress then results
- [ ] Trade row click opens the chart at that time
