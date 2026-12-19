# 32: Book Hints

**What to build:** Client rule Hints from the order book of the Focus symbol: H06 price within 0.3% of a Wall, H07 Wall pulled (≥ 70% gone in ≤ 3 s without trades at the level), H13 ±0.5% imbalance ≥ 0.4 for > 10 s, H19 spread from `<symbol>@bookTicker` (real-time) > 3× its 1 h median.

PRD: §11.3 (H06, H07, H13, H19), §2 (bookTicker note). Original task: T18 (part).

**Blocked by:** 30 Tracer: hints engine and signal-derived Hints; 22 Walls and imbalance

**Status:** ready-for-agent

- [ ] Each rule fires on a book fixture and respects its cooldown
