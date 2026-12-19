# 40: Historical archive loader

**What to build:** Loader for data.binance.vision USDⓈ-M archives: daily and monthly klines, metrics (OI, long/short, taker ratio), and a check for `bookDepth` and `aggTrades`; SHA-256 CHECKSUM verified; cached per symbol/interval/date and never re-downloaded; today and yesterday filled via REST klines (limit 1500) through the limiter. README documents which archives exist, their format, and what the backtest will have to disable.

PRD: §12.1. Original task: T15.

**Blocked by:** 04 Resilient data connections

**Status:** ready-for-agent

- [ ] One day of BTCUSDT downloaded, checksum-verified and parsed into App. A Candle
- [ ] Bad checksum → file rejected
- [ ] README report on metrics / bookDepth / aggTrades
