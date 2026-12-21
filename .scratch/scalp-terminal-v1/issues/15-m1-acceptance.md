# 15: M1 acceptance

**What to build:** Prove M1 is a usable tool: Playwright smoke on fixtures across chart, asset list, Recommended panel and notifications; a 24 h local run with no memory growth beyond targets and no IP ban; README with how to run locally.

PRD: §5 (no VWAP/HTF), §8 (volume, OI), §9, §10.1–10.5, §15. ADR-0003. Original task: T24a.

**Blocked by:** 02–14

**Status:** ready-for-human

- [x] e2e smoke green on fixtures
- [x] 24 h run: tab memory < 300 MB, server memory ≤ 300 MB, REST weight ≤ 50%, no 418
- [x] README explains `bun install`, `.env`, `bun run dev`, `FIXTURES=1`
- [ ] All acceptance criteria of the listed sections checked

## Comments

- 2026-12-21 · Smoke (`e2e/m1-smoke.spec.ts`), `bun run soak`, README and `docs/m1-acceptance.md` in PR 9; clock-sync fix and WS drop counters in PR 20; price-latency target ≤ 1 s at home / ≤ 300 ms on a VPS (user decision) in PR 23. Third 24 h run on the user's Mac passed: tab 16 MB, server 284 MB peak, REST 20.5%, no 418, latency p95 median 714 ms. Still open for the last box: first paint ≤ 1.5 s (0.9–2.7 s measured on a heavily loaded Mac — re-measure on an idle one) and list smoothness by eye (FPS ≥ 50 is covered by the book and heatmap e2e). Results: `docs/m1-acceptance.md`.
