# 12: Breakout 15m end-to-end

**What to build:** The second Signal. Universe on the server: TRADING USDT-M perpetual, ≥20M 24h turnover, listed ≥3 days, not TradFi or stablecoin, warmed up (200 closed 15m + 300 closed 5m candles; until then «прогрев» and no Breakout). Warm-up through the REST limiter at ≤50% of the weight limit, highest turnover first (~3 min for ~500 symbols); live candles from `kline_15m` / `kline_5m` on two `/market` connections, subscribed in batches of 200 with ≥150 ms pauses. Pure indicator functions shared with chart and backtest: ATR(14) Wilder, EMA, SMA, BBW, PercentRank, Squeeze, RVOL with close projection. Breakout state machine long/short: Preparing → Breaking → Confirmed / Failed, touches T, consolidation, trend vs EMA50, «перегрет» flag, Breakout Strength (OI term from ticket 11). States are journaled in `signals`. The panel gains «Пробой ЛОНГ» / «Пробой ШОРТ» tabs sorted by Breakout Strength (status · level · distance % and ATR · RVOL · ΔOI 45 min · strength · time), ▲/▼ badges in the asset list, RVOL column in the Impulse tab. Row click opens the symbol on 5m with the breakout level dashed; double-click opens 15m.

PRD: §10.1, §10.3, §10.4, §10.5 payload, §5 indicator rules. Original task: T14, T16a, T13 (part).

**Blocked by:** 09 Impulse end-to-end; 11 Bybit market-wide OI

**Status:** ready-for-agent

- [ ] Indicator functions match reference values (unit tests)
- [ ] H_N, ATR, RVOL, Breakout Strength match reference values on a recorded fixture
- [ ] After server restart, Breakout signals appear ≤ 60 s
- [ ] REST weight stays ≤ 50% of the limit during warm-up (log of `X-MBX-USED-WEIGHT-1M`)
- [ ] e2e on fixture: click a breakout row → chart shows the level
