# 11: Bybit market-wide OI

**What to build:** Bybit V5 as the required secondary source for OI (ADR-0001). Binance ↔ Bybit symbol mapping by base asset + USDT + perpetual, `1000…` prefixes turned into quantity multipliers, ambiguous matches treated as absent. The server subscribes to Bybit `tickers.{symbol}` for all screener symbols (snapshot + delta, missing field = unchanged) and keeps OI per symbol. The OI pane gets the Binance / «Сумма Binance + Bybit» toggle (default Sum). The Impulse tab gains the «изменение OI за 15 мин» column. If Bybit is unreachable, OI-based values show «нет данных»; the terminal never switches exchanges.

PRD: §2 «Bybit V5», §8 OI (Sum), §10.2 columns. ADR-0001. Original task: T19a.

**Blocked by:** 09 Impulse end-to-end; 10 Volume and OI panes (Binance)

**Status:** resolved

- [x] Bybit OI on fixture matches Bybit REST (`lib/exchange/bybit/fixture.test.ts` on `fixtures/bybit/`: the stream at a 5-minute boundary equals the REST point stamped with it exactly, so Bybit stamps the end of the period like Binance)
- [x] Mapping unit-tested incl. `1000PEPE`-style prefixes and ambiguous cases
- [x] Bybit outage → «нет данных», no crash
