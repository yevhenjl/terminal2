# 14: Browser notifications and sound

**What to build:** New Signals reach the trader when they are not looking. Notification API permission is requested from a button in settings, never on load; a notification fires only when the tab is not focused. Short sounds differ for long, short and Impulse, play only after the first user click, with volume and on/off in settings and the `M` hotkey to mute. Filters: favorites only, Breakout Strength ≥ 70 (until SR exists), new Impulse always.

PRD: §10.4, §13.1. Original task: T21a.

**Blocked by:** 06 Server settings store; 09 Impulse end-to-end; 12 Breakout 15m end-to-end

**Status:** resolved

- [x] Notification arrives when the tab is unfocused, not when focused
- [x] Sound plays only after the first click; `M` mutes
- [x] Filters respected (e2e on fixture)

## Comments

- 2026-12-19 · Done on branch `claude/project-thread-a2oequ`. `lib/notify/` (filter, Web Audio sounds, `SignalNotifier`), wired in `Terminal` through `useSignalNotifications`; «Уведомления о сигналах» in the gear panel; `M` and the top-bar speaker switch the sound. `e2e/notifications.spec.ts` checks focus, the first click, `M` and the filters on a scripted stream. Decisions are in `DECISIONS.md`.
