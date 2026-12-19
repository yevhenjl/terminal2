# 20: Tracer: Bybit book strip

**What to build:** The first slice of the order book map: a 140–180 px horizontal histogram right of the candles fed by the full Bybit book. The browser opens Bybit `orderbook.full.{symbol}` directly; the up-to-10 000-level REST snapshot comes through `/api/depth`. Books are kept as `Map<priceTicks, qty>` per side in a Web Worker, aggregated into bins with the zoom-dependent nice(Δ) step, bin USDT N_b, width ∝ sqrt (setting: linear / sqrt / log). Series primitive positions bars by `priceToCoordinate`; redraw ≤ 5/s; book coverage boundary drawn dashed. `B` toggles. Symbol mapping comes from ticket 11.

PRD: §2 «Bybit V5» (orderbook.full, proxy), §6 «Данные», «Агрегация», «Отрисовка». ADR-0001. Original task: T19b, T12 (part).

**Blocked by:** 05 Full chart; 11 Bybit market-wide OI

**Status:** ready-for-agent

- [ ] Bybit book on fixture matches the snapshot
- [ ] Bin sum matches manual calculation from REST snapshot (< 1% diff)
- [ ] ≥ 50 FPS with the strip on
