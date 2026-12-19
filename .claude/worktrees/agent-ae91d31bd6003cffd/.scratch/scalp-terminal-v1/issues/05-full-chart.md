# 05: Full chart

**What to build:** The complete candle chart from PRD §5 (except VWAP and HTF levels): timeframes 1m/5m/15m/1h with hotkeys `1`–`4` and a 60 s per-symbol cache for instant switching back; history loads 500 more candles on scroll-left; the last-price line and label update from `<symbol>@aggTrade`; countdown `mm:ss` to candle close on the price line; indicator warm-up rule (shown after 3·N candles). Header shows symbol, last price, 24h change, mark price, funding normalised to 8 h (`fundingInfo`, cached 1 h) with a timer to the next funding. Switching symbol/TF uses UNSUBSCRIBE/SUBSCRIBE on the existing sockets, never new ones. Persisting the last symbol/TF is NOT part of this ticket (see 06).

PRD: §2 (fundingInfo, markPrice), §4 header, §5 «Загрузка и обновление», «Отображение». Original task: T08.

**Blocked by:** 04 Resilient data connections

**Status:** ready-for-agent

- [ ] TF switch renders < 1 s, < 200 ms from cache
- [ ] OHLC of the last 100 closed candles matches Binance Futures (fixture test)
- [ ] Price line updates from aggTrade; candle body from kline
- [ ] Funding shown as funding8h with countdown; unit test for normalisation
- [ ] Scroll-left loads older history with no duplicates
