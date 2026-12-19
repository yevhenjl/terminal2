# 10: Volume and OI panes (Binance)

**What to build:** Two lower panes of the same chart sharing the time axis. Volume: USDT by default with a USDT / coins toggle, candle-coloured bars, SMA20 line, bars above 2×SMA20 highlighted, semi-transparent projection tail for the forming candle (no projection in the first 25% of the candle). OI: `/api/oi` proxy for `openInterestHist` with period = chart TF (1m shows the 5m series stepped), `sumOpenInterestValue` with a coins toggle, each point aligned to its candle by the end-of-period rule (fixture-verified), gaps not interpolated, scroll-left loading, «нет данных» beyond 30 days; live point from `/fapi/v1/openInterest` every 10 s × mark price; legend with current OI and Δ over 1, 3, 12 candles. Pane heights draggable.

PRD: §8 «Объём», «Open Interest» (Binance part). Original task: T09.

**Blocked by:** 05 Full chart

**Status:** ready-for-agent

- [ ] Volume bars match Binance (fixture)
- [ ] OI points sit under their candles with no shift (fixture test of the alignment rule)
- [ ] Last OI point updates at least every 10 s
- [ ] Projection formula unit-tested including the 25% floor
