# 15: M1 acceptance

**What to build:** Prove M1 is a usable tool: Playwright smoke on fixtures across chart, asset list, Recommended panel and notifications; a 24 h local run with no memory growth beyond targets and no IP ban; README with how to run locally.

PRD: §5 (no VWAP/HTF), §8 (volume, OI), §9, §10.1–10.5, §15. ADR-0003. Original task: T24a.

**Blocked by:** 02–14

**Status:** ready-for-human

- [ ] e2e smoke green on fixtures
- [ ] 24 h run: tab memory < 300 MB, server memory ≤ 300 MB, REST weight ≤ 50%, no 418
- [ ] README explains `bun install`, `.env`, `bun run dev`, `FIXTURES=1`
- [ ] All acceptance criteria of the listed sections checked
