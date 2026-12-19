# 07: Asset list with live prices from the server stream

**What to build:** The tracer for the server contour. The screener engine starts once in `instrumentation.ts` (`register()`, only when `NEXT_RUNTIME === 'nodejs'`, singleton on `globalThis`), subscribes to `!miniTicker@arr`, keeps a 360-point per-second price ring buffer per symbol and computes the 5m change. `/api/stream` (SSE, nodejs runtime, force-dynamic) sends `snapshot` on connect, `tickers` once a second and a `: ping` heartbeat every 15 s; every event carries `ts` corrected by the exchange clock offset. `/api/symbols` serves exchangeInfo (cached 1 h) filtered to TRADING USDT-M `PERPETUAL` (no TradFi, no stablecoin bases, no quarterlies) plus 24h tickers (cached 30 s). The right column shows a virtualized list: ticker, last price (300 ms flash on change), 5m %, 24h %, 24h turnover; sort by header click (default turnover); search by substring with prefix matches first and RU→EN keyboard-layout fix, Enter opens first; liquidity filter (default 10M); click opens the symbol; `/` focuses search, `↑`/`↓` move between assets.

PRD: §3 (two contours, SSE), §9, §10.5 (`tickers`, `ts`). Original task: T10 (part), T14 (tracer).

**Blocked by:** 04 Resilient data connections

**Status:** resolved

- [x] Search responds < 50 ms; «иес» finds BTC
- [x] Scrolling 500 rows with live updates has no jank
- [x] Engine starts exactly once in dev and prod; Route Handlers see the same instance
- [x] TradFi and stablecoin filters covered by a test on a real exchangeInfo fixture

## Comments

- Search: 600 symbols in under 50 ms is asserted in `lib/assets/search.test.ts`; in the real page (518 symbols, headless Chrome, production build) a query took 4 to 17 ms from input to the filtered DOM. «иес» finds BTC (unit, component and e2e tests).
- Jank cannot be proven by a test. Measured once in headless Chrome against the real stream, production build, 518 rows scrolled up and down for 12 s with live updates: p50 and p95 frame time 16.7 / 16.8 ms (60 fps), but a few long frames of 100 to 200 ms appeared, and they also appeared in a control run without scrolling. The machine was under a load average above 100 (other agents running), so the spikes cannot be attributed to the list; only about 40 rows are in the DOM at any time, rows are memoised, and the flash is a CSS animation. Re-check on a quiet machine.
- «Engine starts exactly once in dev and prod»: `lib/server/runtime.test.ts` loads two copies of the module and checks one engine and one WebSocket; `next dev` and `next start` were run by hand and each logged `screener: started` once and showed a single `/market` connection in `/api/health`.
- «TradFi and stablecoin filters»: `lib/exchange/binance/symbols.test.ts` runs on `fixtures/binance/exchangeInfo-universe.json`, real rows recorded from Binance (TSLAUSDT, XAUUSDT, USDCUSDT, a quarterly, USDC-quoted, SETTLING and PENDING_TRADING contracts).
- PRD deviation: no `runtime` / `dynamic` exports on `/api/stream`, see DECISIONS.md (Cache Components forbids them).
