# 09: Impulse end-to-end

**What to build:** The first Signal from detection to screen. Server Impulse detector over every listed symbol with ≥10M 24h turnover (no listing-age or warm-up filters): sliding-window min/max via monotonic deques, M↑₅ / M↓₅ against ±5%, simple return R₅, optional «Волатильность» mode by range, active while the condition holds plus a 10-min grey tail («сигнал X мин назад»), repeat no sooner than 15 min unless +2.5% beyond the previous, cold start by 1m klines (`limit=6`). Signals are journaled to the `signals` table (migration here). `/api/stream` adds `diff` (changed rows each second) and `signal` events. The «Рекомендуемые» slide-out panel (`R` hotkey, counter on the button pulsing on new signals) opens with the «Импульс ≥5%/5m» tab: symbol · direction · M₅ · R₅ · signal time, sorted by time then |M₅|; ⚡ badge in the asset list; row click opens the symbol, panel stays open. Columns RVOL, ΔOI, SR and reversal are added by later tickets.

PRD: §4 «Рекомендуемые», §9 badge/button, §10.1 Impulse universe, §10.2, §10.4 journal, §10.5. Original task: T14 (part), T16a (part).

**Blocked by:** 06 Server settings store; 07 Asset list with live prices from the server stream

**Status:** resolved

- [x] Price move on the exchange → Impulse visible in UI ≤ 3 s (fixture replay)
- [x] M₅ matches reference values on a recorded fixture
- [x] Repeat rules unit-tested
- [x] Each Signal and state change is in `signals`

## Comments

- 2026-12-19 · Done on branch `claude/project-thread-hhsub7`. Detector with monotonic deques, repeat rules, 10-min tail, cold start by 1m klines, `signals` journal (migration 2), SSE `diff` / `signal`, «Рекомендуемые» panel with the Impulse tab (`R`), counter with pulse, ⚡ badge, «Волатильность» mode in the gear. Latency tested server-side (frame → `signal` ≤ 1 s) and in e2e (event → ⚡ ≤ 3 s); M₅ checked against brute force on the recording. Decisions are in `DECISIONS.md`.
