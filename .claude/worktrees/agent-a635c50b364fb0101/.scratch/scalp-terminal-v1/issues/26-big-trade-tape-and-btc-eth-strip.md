# 26: Big-trade tape and BTC/ETH strip

**What to build:** A collapsible 200 px tape at the bottom of the right column from the active symbol's `@aggTrade` (field `q`, `m=true` = seller aggressor): same-side trades within 100 ms merged, prints ≥ max(10 000 USDT; 0.1 × avg 1m turnover over 1 h), last 200 rows (time · price · USDT · side colour). Prints ≥ 5× threshold drawn as circles on the chart; next to each Wall, how much of it was filled in the last minute. Header context strip with BTC and ETH price and 5m / 1h change (updates each second), click opens BTC. The β of the active symbol to BTC is added in ticket 28.

PRD: §4 «Полоса контекста», «Лента крупных сделок», §8 «Лента крупных сделок». Original task: T27.

**Blocked by:** 22 Walls and imbalance

**Status:** ready-for-agent

- [ ] On fixture the tape shows every print above the threshold
- [ ] BTC/ETH strip updates once per second
