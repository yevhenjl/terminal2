# 13: Candidates and Focus

**What to build:** The server knows which symbols deserve the expensive data. The browser reports Focus via `POST /api/focus { symbols }` on symbol or layout change; the server keeps the set with a 60 s TTL. Candidate set = Universe symbols with an active Signal in any state (top-30 by SR is added in ticket 28); Focus symbols are always evaluated as Candidates. For Candidates without a Bybit match, OI falls back to `openInterestHist` period=5m limit=13 through a queue respecting the `/futures/data` limit. `/api/health` lists Focus, Candidates and screener symbol count.

PRD: §3 (focus), §10.1 Candidate, §10.3 OI fallback, App. B `focus.ttlSec`. Glossary: Candidate, Focus. Original task: T14 (part).

**Blocked by:** 12 Breakout 15m end-to-end

**Status:** resolved

- [x] Focus expires after TTL without refresh (unit test)
- [x] Symbol with a signal becomes a Candidate; drops out when the signal ends
- [x] OI fallback never exceeds the `/futures/data` limit

## Comments

- 2026-12-19 · Done on branch `claude/project-thread-4pa3ts`. `POST /api/focus` with a per-page id and a 60 s TTL (the page repeats its report every 30 s), `ScreenerEngine.candidates()` (Universe symbols with an Impulse or Breakout row), the OI fallback queue in `lib/server/oi-fallback.ts` (≤ 500 of the 1000 `/futures/data` requests per 5 min, paused near the IP-wide cap), `/api/health` lists Focus, Candidates and the fallback. Decisions are in `DECISIONS.md`.
