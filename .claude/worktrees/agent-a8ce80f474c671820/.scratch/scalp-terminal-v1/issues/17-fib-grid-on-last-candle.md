# 17: Fib grid on the last candle

**What to build:** Auto Fib grid over the last closed candle (setting for the forming candle), rebuilt on each close. Fib Extension (default) and Fib Retracement orientations as a setting. Levels k ∈ {0 … 2.618} rounded to tickSize; 1.414–1.618 zone filled at ~15% accent, its lines 2 px with bold labels and axis price labels; other levels dim, visible set configurable. Series primitive with `autoscaleInfo()` covering up to 1.618. Doji fallback (R < 0.15·ATR or < 3 ticks → previous adequate candle, marked). `Alt+click` sets a manual anchor, `Alt+click` on empty space returns to auto. `F` toggles. Zone flashes when price enters.

PRD: §7 (except Swing Leg anchor), §4 colors. Glossary: Fib Extension / Fib Retracement. Original task: T11 (part).

**Blocked by:** 05 Full chart

**Status:** ready-for-agent

- [ ] Levels match formula to 1 tick (unit test incl. the §7 example table)
- [ ] 1.414–1.618 zone always on screen under autoscale
- [ ] Grid rebuilds ≤ 1 s after candle close
