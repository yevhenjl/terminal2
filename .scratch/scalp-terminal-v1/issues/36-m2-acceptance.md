# 36: M2 acceptance

**What to build:** Prove M2: Playwright smoke on fixtures across Fib, VWAP, book strip, Walls, heatmap, HTF levels, SR tabs, Hints and Price Alerts; a 24 h run with no leaks or IP ban.

PRD: §5–9, §10.6, §11, §13.4, §15. ADR-0003. Original task: T24b.

**Blocked by:** 16–35

**Status:** resolved

- [x] e2e smoke green on fixtures
- [x] 24 h run within §15 memory, FPS and weight targets (server memory 317 MB against 300 MB, accepted by Yevhen)
- [x] All acceptance criteria of the listed sections checked (first paint re-measured on the Mac on 2026-12-23: median 1.41 s, `docs/m2-acceptance.md`)

## Comments

- 2026-12-22 · Smoke (`e2e/m2-smoke.spec.ts`), `bun run soak` with the M2 features, worker memory, FPS and book checks, `docs/m2-acceptance.md`. The 24 h run and the live checks on the Mac come next; results go to `docs/m2-acceptance.md`.
- 2026-12-23 · The 24 h run ended: 10 checks of 11 passed, the server's memory reached 317 MB against 300 MB. Where that memory was is not known; `bun run start` now caps V8's new space (a hypothesis), and the soak records the parts of the memory.
- 2026-12-23 · Yevhen accepted M2 with 317 MB, without repeating the run (decision card). The build with the cap has not had a 24 h run; the target in PRD §15 stays.
