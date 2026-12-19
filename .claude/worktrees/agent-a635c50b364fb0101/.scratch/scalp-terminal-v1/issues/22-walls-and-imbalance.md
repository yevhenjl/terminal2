# 22: Walls and imbalance

**What to build:** Wall detection on the aggregated book: robust z-score (median/MAD) ≥ 4 among non-zero bins of the same side within ±3% of mid (not past coverage; skip if < 20 non-zero bins), sum ≥ max(25 000 USDT, 5 × median bin in ±1%), persisted ≥ 30 s (dashed «новая» until then). Each Wall keeps price, USDT, first-seen time, distance in % and ATR, and absorb time vs. average 1m turnover over 1 h («≈ 3 мин»). A Wall that vanishes while price is > 0.1% away shows «снята» for a few seconds. Labels `850K` / `1.2M` only on Walls with bars > 10 px; hover tooltip with range, USDT, coins, age. Header shows imbalance I for ±0.5% and ±1%.

PRD: §6 «Поиск плотностей», «Дисбаланс», «Отрисовка». Glossary: Wall. Original task: T12 (part).

**Blocked by:** 21 Binance local book, Sum and RPI

**Status:** ready-for-agent

- [ ] Wall rules unit-tested on a book fixture
- [ ] Imbalance matches formula
- [ ] Spoof label appears when a far Wall is pulled
