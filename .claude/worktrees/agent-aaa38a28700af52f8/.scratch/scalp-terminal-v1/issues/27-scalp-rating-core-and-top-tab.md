# 27: Scalp Rating core and Top tab

**What to build:** The Scalp Rating on the server, recomputed every 5 s for the Universe. New inputs: `!bookTicker` 5-min spread median, `!markPrice@arr@1s` funding (normalised by `fundingInfo`, next funding `T`), 14-day 1h candles for time-of-day RVOL (cached daily). New pure indicators: NATR, ER₁₂, CHOP₁₄, β and RS over 288 5m candles. Exclusion filters, Direction from active Signal or last-hour return with Direction Mode (`auto` = momentum), eight components with weight renormalisation when data is missing, four penalties, SR = max(0, …), EMA smoothing α = 0.3 and rank hysteresis (> 2 points), ties by s_eff then turnover. «Топ для скальпа» becomes the default tab of the panel: # · symbol · SR number + bar · ▲/▼ · signal badge · 3 «почему» chips · NATR₅ · spread bps · «ожидание» («—» until backtest), «не откалиброван» on the SR header, hover shows full component/penalty breakdown. `dSource` recorded per row.

PRD: §10.6 steps 1–5, §2 (bookTicker, fundingInfo). Glossary: Scalp Rating, Direction, Direction Mode. Original task: T16 (part), T13 (part).

**Blocked by:** 13 Candidates and Focus

**Status:** ready-for-agent

- [ ] Unit tests with hand calculation for ER, CR, RVOL tod, β, CHOP, trapezoid, each penalty
- [ ] Missing component → excluded and weights renormalised to 100
- [ ] Top tab ordered by SR, stable under small changes
