# 16: Delta and CVD volume modes

**What to build:** The volume pane gets three modes in its legend: «Объём» (default), «Дельта», «CVD». Delta is a histogram around zero, 2·takerBuyQuote − quoteVolume, from kline fields for closed candles and `q`/`Q` for the forming one, cross-checked by aggTrade. CVD is a line starting at zero at the first visible candle or at 00:00 UTC (setting).

PRD: §8 «Дельта и CVD». Original task: T09b.

**Blocked by:** 10 Volume and OI panes (Binance)

**Status:** ready-for-agent

- [ ] Delta and CVD match hand calculation on fixture
- [ ] CVD anchor setting switches between first visible candle and 00:00 UTC
