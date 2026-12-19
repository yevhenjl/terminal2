# 14: Browser notifications and sound

**What to build:** New Signals reach the trader when they are not looking. Notification API permission is requested from a button in settings, never on load; a notification fires only when the tab is not focused. Short sounds differ for long, short and Impulse, play only after the first user click, with volume and on/off in settings and the `M` hotkey to mute. Filters: favorites only, Breakout Strength ≥ 70 (until SR exists), new Impulse always.

PRD: §10.4, §13.1. Original task: T21a.

**Blocked by:** 06 Server settings store; 09 Impulse end-to-end; 12 Breakout 15m end-to-end

**Status:** ready-for-agent

- [ ] Notification arrives when the tab is unfocused, not when focused
- [ ] Sound plays only after the first click; `M` mutes
- [ ] Filters respected (e2e on fixture)
