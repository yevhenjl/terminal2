# 19: Session and anchored VWAP

**What to build:** Two VWAP lines on the main chart, toggled by «VWAP» in the header and `V`. Session VWAP from 00:00 UTC with ±1σ, ±2σ, ±2.5σ bands; anchored VWAP from point A of the last Swing Leg or from a candle chosen by `Alt+Shift+click` (anchors saved in settings). Sums always use 1m candles regardless of chart TF, loading up to 1500 1m candles back to the anchor. One pure VWAP function shared by chart, screener and backtest.

PRD: §5 «VWAP». Original task: T08b.

**Blocked by:** 05 Full chart; 18 Fib Swing Leg anchor

**Status:** ready-for-agent

- [ ] VWAP matches hand calculation to 1 tick on fixture
- [ ] Changing TF does not change the line value
