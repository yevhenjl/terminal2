# 04: Resilient data connections

**What to build:** Harden the data paths so the trader never looks at a silently frozen chart. One WebSocket manager used by browser and server: `/public` and `/market` routes, batched SUBSCRIBE/UNSUBSCRIBE (≤10 msgs/s), ping/pong, reconnect with 1→2→4…30 s backoff ±20% jitter, resubscription, planned reconnect every 23 h, 20 s watchdog. A server REST limiter: token bucket by weight from `exchangeInfo.rateLimits`, `X-MBX-USED-WEIGHT-1M` tracking, separate counter for `/futures/data/*` (1000 per 5 min), pause on 429 via Retry-After, full REST stop on 418 with a red banner in the UI. Exchange clock offset via `/fapi/v1/time` at start and every 10 min. Header connection indicator (green / yellow «переподключение» / red), yellow «данные устарели» frame after 5 s without data, reload of the last 50 candles after reconnect. A `/api/health` skeleton (WS status, last message time, used weight, clock offset, memory).

PRD: §2 (limits, clarifications on time), §5 step 6, §15 «Надёжность», «Наблюдаемость». Original task: T03, T04 (hardening).

**Blocked by:** 02 Tracer: live 5m chart of one symbol

**Status:** resolved

- [x] Fake WS server test: forced disconnect → all subscriptions restored ≤ 5 s
- [x] Unit tests for limiter including 429 (waits) and 418 (stops, banner state)
- [x] Network off 60 s → chart recovers with no candle gaps
- [x] Invalid messages are logged and skipped without killing the stream
- [x] `/api/health` returns the listed fields; clock offset > 1 s shows a warning

## Comments

- 2026-12-17 · Done on branch `t04-resilient-data-connections`. The WS manager, limiter, clock sync, health and the feed repair are covered by unit tests (fake WS server, fake timers); e2e covers the drop → yellow → green path, the stale frame and the ban banner. `/market/ws` + SUBSCRIBE and `/api/health` were also checked against real Binance. Decisions are in `DECISIONS.md`.
