# 24: HTF period levels

**What to build:** Layer 1 of higher-timeframe levels. Header switch «Уровни: 4ч · 1д · 1н · Выкл» (default 1d, `L` cycles, saved as `htfLevels`). HTF candles from REST (4h 500, 1d 365, 1w 104) plus the live HTF kline stream. Lines for PH/PL (solid 2), O (dashed 2), PM (dotted 1), naked POC (purple dashed, approximated from lower-TF candles into 0.1·ATR bins, fades after first touch), PC (off by default). UTC period boundaries. One series primitive, no autoscale influence, labels at the right edge of the candle area. Pure functions shared with backtest.

PRD: §5 «Уровни старшего таймфрейма» (Слой 1, Отрисовка). Original task: T25 (part).

**Blocked by:** 05 Full chart

**Status:** ready-for-agent

- [ ] Period levels equal High/Low/Close of the REST HTF candle
- [ ] Switching 4h/1d/1w/Off redraws ≤ 300 ms without chart reload; Off clears all
- [ ] POC approximation unit-tested
