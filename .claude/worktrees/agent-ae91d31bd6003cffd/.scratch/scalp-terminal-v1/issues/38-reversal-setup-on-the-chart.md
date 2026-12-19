# 38: Reversal Setup on the chart

**What to build:** What the trader sees for a Reversal Setup received over SSE. Verdict badge above the hint toasts («Тренд жив», «Истощение», «Триггер», «Отмена») with E; trigger level dashed in Exhaustion; in Trigger a position rectangle (red to SL, green bands to TP1–TP3, price / % / R on each line, SL/TP also on the price axis), greyed when wide stop or «не окупает издержки». Plan card with E component breakdown, state, costs, and the history line («нет данных» until backtest). Dragging SL or TP recomputes R:R and size with the same pure plan function. `X` shows/hides the plan. «алерт» button on SL/TP lines. Clicking an Impulse row opens the symbol with the plan visible.

PRD: §4 «Плашка разворота», §10.7 «Отображение на основном графике», §10.2 (row click). Original task: T26 (part).

**Blocked by:** 37 Reversal Setup engine (server only); 34 Price Alerts

**Status:** ready-for-agent

- [ ] e2e on pump-and-fade fixture shows badge transitions and the rectangle at Trigger
- [ ] Dragging SL recalculates R:R and size to 1 tick
- [ ] Browser never computes state or E itself
