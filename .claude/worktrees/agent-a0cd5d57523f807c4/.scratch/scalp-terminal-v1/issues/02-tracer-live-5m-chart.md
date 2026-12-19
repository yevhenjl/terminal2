# 02: Tracer: live 5m chart of one symbol

**What to build:** The thinnest end-to-end path through the chart contour: open the app and see BTCUSDT 5m candles that update live. Includes the screen layout shell from PRD §4 (header, main chart area, right column placeholder), a `/api/klines` Route Handler that proxies Binance klines with zod validation and basic weight tracking, a minimal browser WebSocket client on the Binance `/market` route, the buffer-then-merge-by-openTime history load, and lightweight-charts with price format from the symbol's tickSize. Attribution logo stays on.

Record a small real REST + kline-stream sample under fixtures so the merge logic is unit-tested without network.

PRD: §2 (REST, WebSocket routes), §3, §4, §5 «Загрузка и обновление» steps 1–4, «Отображение» (tickSize, UTC time, default zoom). Original task: T07 (part), T08 (part).

**Blocked by:** 01 Scaffold, canonical types and defaults

**Status:** resolved

- [x] Page shows 1000 historical 5m candles plus a live last candle that updates from `@kline_5m` on the `/market` route
- [x] A candle closing during the history load is not lost (unit test on fixture)
- [x] Price axis precision follows tickSize; time is local via formatters, data stays UTC seconds
- [x] e2e: layout zones from §4 are present

## Comments

- 2026-12-17 · Done on branch `t02-live-5m-chart`. typecheck, lint, unit tests, build and e2e are green; the live page was also checked against real Binance (1000 candles, header price moving, tickSize precision). The race test uses a real fixture where a 5m candle closes between the REST answer and the stream. Decisions are in `DECISIONS.md`.
