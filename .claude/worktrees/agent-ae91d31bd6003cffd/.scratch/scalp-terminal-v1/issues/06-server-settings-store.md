# 06: Server settings store

**What to build:** Settings live on the server and survive restarts. SQLite with idempotent migrations, the `settings` table holding the App. A `Settings` object as the single source of truth (defaults from App. B, user overrides on top), `GET/PUT /api/settings`, and the gear panel shell (Esc closes) with the first settings. The last opened symbol and TF are saved here and restored on load. View-only state (pane heights, last open panel) goes to localStorage.

PRD: §3 «Стек» (settings storage), «Хранилище», §4 gear, §5 (last TF and symbol). Original task: T06, T23 (part).

**Blocked by:** 05 Full chart

**Status:** ready-for-agent

- [ ] Migrations are idempotent; CRUD unit test
- [ ] Change TF and symbol → restart server → reload → same symbol and TF
- [ ] Gear panel edits a setting that persists across restart
