# 23: Book heatmap

**What to build:** Order-book history under the candles (`T` toggles, on by default for 5m). Every second the worker snapshots fixed-step bins (0.05% of price at open, rounded to tickSize) within ±3% of mid into a 60-min Float32Array ring buffer; each candle shows the per-bin average over its time. Brightness = log of bin sum normalised to the 99th percentile of the visible area, blue-green for bids, yellow-red for asks, opacity ≤ 60%. Pane primitive with bottom z-order, redraw ≤ 1/s, «история с HH:MM» label at the left edge. Same Book Source as the strip.

PRD: §6 «Тепловая карта стакана во времени». Original task: T12 (part).

**Blocked by:** 21 Binance local book, Sum and RPI

**Status:** ready-for-agent

- [ ] Ring buffer memory stays ~1.7 MB
- [ ] Per-candle averaging unit-tested
- [ ] ≥ 50 FPS with heatmap and strip on
