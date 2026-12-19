# 33: Chart Hints

**What to build:** Client rule Hints from chart data of the Focus symbol, evaluated on the chart TF: H08 price in the Fib 1.414–1.618 zone, H12 projected volume ≥ 3× SMA20 (not before 25% of the candle), H15 price/CVD divergence over 20 candles, H17 chop (ER12 < 0.2 and CHOP > 61.8), H18 funding in < 3 min, H21 price at an HTF Zone with S ≥ 6 (or ≤ 0.2% away), H22 liquidity sweep beyond PH/PL or a strong zone with close back inside, H26 price beyond session VWAP ±2.5σ.

PRD: §11.3 (H08, H12, H15, H17, H18, H21, H22, H26), §5 (H21, H22). Original task: T18 (part).

**Blocked by:** 30 Tracer: hints engine and signal-derived Hints; 16 Delta and CVD volume modes; 18 Fib Swing Leg anchor; 19 Session and anchored VWAP; 25 HTF Zones and Zone Strength

**Status:** ready-for-agent

- [ ] Each rule unit-tested on candle fixtures, including H22 two-candle return
- [ ] Per-level cooldowns for H21/H22 respected
