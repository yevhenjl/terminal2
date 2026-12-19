# 28: SR wired through the screener

**What to build:** SR becomes the ordering everywhere it should be: Breakout tabs sort by SR, Impulse tab gets an SR column, top-30 by SR join the Candidate set, browser notification filter switches to SR ≥ 70. Every minute the top-50 with all components goes to `rating_snapshots` (migration here). Weights and thresholds are editable in settings and applied without restart. The BTC/ETH strip shows β of the active symbol to BTC over 24 h.

PRD: §10.3 (sort), §10.1 Candidate, §10.6 step 5 and acceptance, §4 context strip (β), §13.1 filter. Original task: T16 (part), T27 (β).

**Blocked by:** 27 Scalp Rating core and Top tab; 26 Big-trade tape and BTC/ETH strip

**Status:** ready-for-agent

- [ ] Changing a weight in settings changes SR on the next recalc, no restart
- [ ] `rating_snapshots` gets one row set per minute
- [ ] Candidate set includes top-30 by SR
