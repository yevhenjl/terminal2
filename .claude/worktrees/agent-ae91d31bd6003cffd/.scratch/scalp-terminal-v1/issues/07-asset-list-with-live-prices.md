# 07: Asset list with live prices from the server stream

**What to build:** The tracer for the server contour. The screener engine starts once in `instrumentation.ts` (`register()`, only when `NEXT_RUNTIME === 'nodejs'`, singleton on `globalThis`), subscribes to `!miniTicker@arr`, keeps a 360-point per-second price ring buffer per symbol and computes the 5m change. `/api/stream` (SSE, nodejs runtime, force-dynamic) sends `snapshot` on connect, `tickers` once a second and a `: ping` heartbeat every 15 s; every event carries `ts` corrected by the exchange clock offset. `/api/symbols` serves exchangeInfo (cached 1 h) filtered to TRADING USDT-M `PERPETUAL` (no TradFi, no stablecoin bases, no quarterlies) plus 24h tickers (cached 30 s). The right column shows a virtualized list: ticker, last price (300 ms flash on change), 5m %, 24h %, 24h turnover; sort by header click (default turnover); search by substring with prefix matches first and RU→EN keyboard-layout fix, Enter opens first; liquidity filter (default 10M); click opens the symbol; `/` focuses search, `↑`/`↓` move between assets.

PRD: §3 (two contours, SSE), §9, §10.5 (`tickers`, `ts`). Original task: T10 (part), T14 (tracer).

**Blocked by:** 04 Resilient data connections

**Status:** ready-for-agent

- [ ] Search responds < 50 ms; «иес» finds BTC
- [ ] Scrolling 500 rows with live updates has no jank
- [ ] Engine starts exactly once in dev and prod; Route Handlers see the same instance
- [ ] TradFi and stablecoin filters covered by a test on a real exchangeInfo fixture
