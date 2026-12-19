# 34: Price Alerts

**What to build:** Price Alerts that work with the tab closed. `alerts` table (migration here) and `GET/POST/PATCH/DELETE /api/alerts`. Create with `A` at the cursor price or right-click «Алерт здесь»; drawn as a draggable horizontal line with a bell. Conditions: cross up / down / any; by tick or by candle close of a chosen TF; one-shot or repeating (≤ once per 5 min). Server checks every second on `!miniTicker@arr` and on screener candle closes; the browser also checks the active symbol on `@aggTrade`. Firing is a Market Event: `alert` SSE event, derived Hint H27, sound and browser Notification. Alert buttons on chart levels come in ticket 35.

PRD: §13.4, §11.3 (H27), §10.5 (`alert`). Glossary: Price Alert. Original task: T28.

**Blocked by:** 30 Tracer: hints engine and signal-derived Hints; 14 Browser notifications and sound

**Status:** ready-for-agent

- [ ] Tick alert fires ≤ 1.5 s after crossing on fixture
- [ ] Alerts survive server restart
- [ ] Repeating alert never fires more than once per 5 min
