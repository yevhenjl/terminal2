# 03: Fixture recording and offline replay

**What to build:** `bun run fixtures:record` records ≥30 min of raw WebSocket messages and REST responses into fixtures, and a replay player feeds them back at ×1…×20 speed. With `FIXTURES=1` the dev server and the browser run entirely from fixtures, so later tickets (book, screener, hints, rating) can be developed and e2e-tested without network or waiting for market moves. Extend the recorder as later tickets add streams.

PRD: §0 (agent workflow step 3), §16 tip on fixtures, App. C. Original task: T05.

**Blocked by:** 02 Tracer: live 5m chart of one symbol

**Status:** ready-for-agent

- [ ] Recorder captures REST responses and WS messages with timestamps
- [ ] Player replays at selectable speed ×1…×20
- [ ] `FIXTURES=1 bun run dev` shows the live chart with network disabled
- [ ] Playwright runs against fixtures, not the network
