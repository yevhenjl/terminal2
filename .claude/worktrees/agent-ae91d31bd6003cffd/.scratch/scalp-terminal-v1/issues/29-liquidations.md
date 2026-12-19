# 29: Liquidations

**What to build:** Server subscribes to `!forceOrder@arr`, aggregates liquidations per symbol and side in 1-minute windows and per candle of the chart TF, stores them in `liquidations` for 7 days (migration here), and sends them over `/api/stream`. Chart markers: red circle above the candle for liquidated longs (SELL), green below for shorts (BUY), size small < 50K / medium < 500K / large ≥ 500K, amount label on large only. The `liq.cascade` threshold (max(100K; 0.5 × avg 1m turnover over 1 h)) is computed as a pure function for H11 and Reversal Setup. Amounts are a lower bound (stream sends the largest per 1000 ms).

PRD: §2 (`!forceOrder@arr`), §8 «Ликвидации». Original task: T17 (part).

**Blocked by:** 06 Server settings store; 07 Asset list with live prices from the server stream

**Status:** ready-for-agent

- [ ] Liquidation markers on fixture sit on the right candles with right sizes
- [ ] Rows older than 7 days are pruned
- [ ] Cascade threshold unit-tested
