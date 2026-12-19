# 01: Scaffold, canonical types and defaults

**What to build:** A project skeleton that every later ticket builds on: Next.js 16 App Router with TypeScript strict, Tailwind + shadcn/ui (dark theme by default), ESLint, Vitest, Playwright, the bun scripts from PRD App. C (`typecheck`, `lint`, `test`, `test:e2e`, placeholders for `fixtures:record` and `backtest`), `.env.example`, the canonical types from PRD App. A copied as-is, and every default from PRD App. B in one defaults config. Working name «Scalp Terminal», no TradingView name or logo. Also create `DECISIONS.md` for small implementation decisions (PRD §0).

PRD: §0, §3 (stack, structure), App. A, B, C. Original task: T01, T02.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] `bun run build`, `typecheck`, `lint`, `test` and `test:e2e` all run green (with at least one trivial test each)
- [x] All App. A types present verbatim; all App. B keys present as typed constants
- [x] `.env.example` lists every App. C variable except AI ones (ADR-0003); no secrets committed
- [x] `data/` is git-ignored

## Comments

- 2026-12-17 · Done in commit `36b54cc` (`T01: scaffold, canonical types and defaults`). typecheck, lint, 5 unit tests, build and the e2e smoke test are green. Decisions are logged in `DECISIONS.md`. Playwright uses the installed Chrome because the bundled Chromium doesn't support macOS 13. Beyond App. B, the defaults config adds keys for numbers that appear only in the PRD text: the penalty thresholds from §10.6, the reversal trigger TF, and the cascade/tape averaging windows.
