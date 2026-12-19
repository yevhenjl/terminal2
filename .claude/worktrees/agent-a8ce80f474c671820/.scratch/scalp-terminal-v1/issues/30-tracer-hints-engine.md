# 30: Tracer: hints engine and signal-derived Hints

**What to build:** The Hint pipeline end to end. Rule shape `{ id, severity, cooldownSec, scope, evaluate(ctx) }` in one shared pure module; client rules evaluated ≤ 1/s and on candle close, server rules by the screener; dedup key `ruleId+symbol+tf`, cooldown, hysteresis. Derived Hints come from Market Events exactly once with no cooldown: H01–H05 from Breakout state changes and Impulse. Server Hints go to the `hints` table (migration here) and to the browser as `hint` events. UI: up to 3 toast cards top-left under the OHLC legend (info 15 s, warning 30 s, critical until click or condition cancel, critical border pulse), markers on the candle with rule ID and hover text, bell with session history (last 200, severity filter, click scrolls to the candle, `Shift+H`), `H` hides toasts but history keeps recording, per-rule enable / sound / min severity in settings. Russian templates in one texts module. First client rule: H16 (stale data / book desync).

PRD: §3 (hints in two places), §11.1, §11.2, §11.3 (H01–H05, H16), §11.4. Glossary: Hint, Market Event. Original task: T18 (part).

**Blocked by:** 04 Resilient data connections; 06 Server settings store; 12 Breakout 15m end-to-end

**Status:** ready-for-agent

- [ ] On `breakout-15m` fixture H01 appears before the breakout, H03 after the breakout candle closes
- [ ] Same Hint never shown more often than its cooldown; derived Hints once per event
- [ ] H16 appears ≤ 6 s after `context.setOffline` (Playwright)
- [ ] Every Hint stored with `ts, symbol, tf, ruleId, severity, payload`
