# 37: Reversal Setup engine (server only)

**What to build:** Reversal Setups evaluated only on the server (ADR-0002) for Focus symbols and Candidates, after an Impulse or a 5m Swing Leg ≥ 3·ATR₅ within 12 candles; mirrored for drops. Exhaustion Score E from the nine components and `reversal.weights` (always normalised to 100; missing data excluded and marked «нет данных»; no book component). States Trend Alive / Exhaustion / Trigger / Cancelled. For symbols in Exhaustion, on-demand 1m kline and `@aggTrade` streams, capped by `reversal.maxOnDemandStreams` (Focus always, others by E desc; over the cap → «нет 1m данных», cannot reach Trigger). Trigger only on a 1m close below the last higher low near B with price ≥ 0.3·ATR₅ below B, or H22. Cancel on new extreme B + 0.2·ATR₅ or 30 min without Trigger. Trade Plan computed as a pure function: entry, SL with buffer and wide-stop flag, TP1–TP3 with HTF-zone adjustment (no Wall adjustment), cost-adjusted R:R with the 1.0 / 1.5 floors, size from `riskUsdt`, exit split and time stop. State changes go to `reversals` (migration here), the `reversal` SSE event, and derived Hints H23–H25 (H24 info until backtest-confirmed). SR takes `dSource: reversalSetup` in Trigger and skips the overheat penalty there. Impulse tab gets the reversal column (state + E).

PRD: §10.7 (all but chart rendering and manual calculator), §10.6 step 2 and overheat penalty, §11.3 H23–H25. Glossary: Reversal Setup, Exhaustion Score, Trigger, Trade Plan. ADR-0002. Original task: T26 (part).

**Blocked by:** 13 Candidates and Focus; 19 Session and anchored VWAP; 25 HTF Zones and Zone Strength; 28 SR wired through the screener; 29 Liquidations; 30 Tracer: hints engine and signal-derived Hints

**Status:** ready-for-agent

- [ ] On a pump-and-fade fixture states go Trend Alive → Exhaustion → Trigger at the right minutes
- [ ] SL, TPs and size match hand calculation to 1 tick; R:R includes costs
- [ ] New high after Trigger cancels the plan ≤ 1 s
- [ ] On-demand stream cap respected with Focus priority
