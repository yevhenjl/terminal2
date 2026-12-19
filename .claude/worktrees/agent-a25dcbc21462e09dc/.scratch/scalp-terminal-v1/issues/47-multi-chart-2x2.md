# 47: 2×2 multi-chart

**What to build:** Layout switch 1×1 / 2×2 in the header (`G`, saved as `layout`). Modes: one symbol on 1m/5m/15m/1h, or top-4 by SR (refreshed ≤ once per 60 s). Each chart has its own small book strip, Fib and volume; OI pane hidden. Click makes a chart active (asset list and Hints follow it, Focus reported), double-click expands to 1×1. All four charts share the subscription manager, the same two browser WS connections and one book worker. HTF level switch is shared.

PRD: §13.3, §5 (shared HTF switch). Original task: T21b (part).

**Blocked by:** 18 Fib Swing Leg anchor; 22 Walls and imbalance; 28 SR wired through the screener

**Status:** ready-for-agent

- [ ] 4 charts ≥ 50 FPS while scrolling; idle tab CPU ≤ 40% of one core
- [ ] Still exactly two browser WS connections to Binance
