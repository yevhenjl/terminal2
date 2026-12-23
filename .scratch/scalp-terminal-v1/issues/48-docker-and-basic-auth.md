# 48: Docker and Basic Auth

**What to build:** Private deployment: Dockerfile with Next standalone output, one container, `data/` as a volume; Basic Auth in `proxy.ts` when `BASIC_AUTH_USER`/`BASIC_AUTH_PASS` are set; a documented check that the chosen VPS region (Tokyo, ap-northeast-1) can reach Binance and Bybit.

PRD: §15 «Безопасность и развёртывание», App. C. Original task: T30.

**Blocked by:** 36 M2 acceptance

**Status:** ready-for-agent

- [ ] `docker run` opens the terminal with the screener running
- [ ] Without credentials → 401
- [ ] Region reachability check documented in README

## Comments

- 2026-12-23 · `bun run start` passes `--max-semi-space-size=4` to Node (ticket 36, server memory ≤ 300 MB). A container that starts `node server.js` of the standalone output has to pass it too, for example through `NODE_OPTIONS`.
