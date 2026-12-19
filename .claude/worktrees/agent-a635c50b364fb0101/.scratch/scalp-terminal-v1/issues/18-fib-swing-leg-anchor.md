# 18: Fib Swing Leg anchor

**What to build:** Second Fib anchor mode (`Z` toggles candle / Swing Leg, independent of orientation). Pure ZigZag on closed candles with reversal threshold 1.5·ATR(14); the Swing Leg is the last completed A → B move of length ≥ 2·ATR (else the previous one). Grid uses A/B; the leg is drawn dashed A–B and the grid extends from B. The ZigZag/Swing Leg function is reused by VWAP, Reversal Setup and backtest.

PRD: §7 «Якорь По колену». Glossary: Swing Leg. Original task: T11 (part).

**Blocked by:** 17 Fib grid on the last candle

**Status:** ready-for-agent

- [ ] On a 200-candle fixture with known pivots ZigZag finds exactly them
- [ ] Confirmed pivots never repaint on new data
- [ ] `fibAnchor` persists in settings
