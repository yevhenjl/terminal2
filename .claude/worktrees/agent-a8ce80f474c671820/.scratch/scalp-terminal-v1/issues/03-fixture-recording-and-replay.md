# 03: Fixture recording and offline replay

**What to build:** `bun run fixtures:record` records ≥30 min of raw WebSocket messages and REST responses into fixtures, and a replay player feeds them back at ×1…×20 speed. With `FIXTURES=1` the dev server and the browser run entirely from fixtures, so later tickets (book, screener, hints, rating) can be developed and e2e-tested without network or waiting for market moves. Extend the recorder as later tickets add streams.

PRD: §0 (agent workflow step 3), §16 tip on fixtures, App. C. Original task: T05.

**Blocked by:** 02 Tracer: live 5m chart of one symbol

**Status:** resolved

- [x] Recorder captures REST responses and WS messages with timestamps
- [x] Player replays at selectable speed ×1…×20
- [x] `FIXTURES=1 bun run dev` shows the live chart with network disabled
- [x] Playwright runs against fixtures, not the network

## Comments

- 2026-12-17 · Done on branch `t03-fixture-recording-replay`. `bun run fixtures:record [--minutes 30] [--out file]` records REST responses and raw WS messages of `scripts/fixtures-targets.ts` (exchangeInfo, BTCUSDT 5m klines, `btcusdt@kline_5m`) into `fixtures/recording.jsonl`; later tickets extend the targets and re-record. `FIXTURES=1 bun run dev` serves REST from the recording (`fetchBinance`) and replays the stream to the browser over SSE at ×1…×20 (`FIXTURES_SPEED` or `?fixtures_speed=N`). Playwright runs on this path, with the exchange URLs pointed at a dead port. Decisions are in `DECISIONS.md`.
- 2026-12-17 · Follow-up: the Geist font download (`next/font/google` in `app/layout.tsx`) was the one network dependency left in fixture mode; it is now `next/font/local` with the `geist` package, guarded by `lib/offline-fonts.test.ts`. `next build` and e2e verified with outbound network denied. See `DECISIONS.md`.
