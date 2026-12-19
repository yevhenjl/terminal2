# 08: Favorites

**What to build:** Favorites stored as an ordered array in server settings: star in each row and `S` hotkey toggle the active symbol, «Все» / «Избранное» tabs, drag to reorder, JSON import and export.

PRD: §9 «Функции», App. A `Settings.favorites`. Original task: T10 (part).

**Blocked by:** 06 Server settings store; 07 Asset list with live prices from the server stream

**Status:** resolved

- [x] Favorites and their order survive page reload and server restart
- [x] Import of an exported file restores the same list

## Comments

- 2026-12-19 · Done on branch `claude/project-thread-71kdwt`. ★ in the ticker cell and `S` (by key position, so Ы works) toggle; «Все» / «Избранное» tabs; drag to reorder in the favorites tab; JSON import/export. Unit tests for the list helpers, the component and the settings schema; e2e `favorites.spec.ts` (reload, drag, export → import) and the restart test now also checks favorites and their order. Decisions are in `DECISIONS.md`.
