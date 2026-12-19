# 31: Server rule Hints

**What to build:** The market-wide rule Hints evaluated by the screener for every symbol (shown on chart for Focus symbols, elsewhere only via Notifications): H09 OI rising with price, H10 squeeze on falling OI, H11 liquidation cascade (`liq.cascade`), H14 crowded side by funding8h or long/short ratio (fetch `globalLongShortAccountRatio` for Candidates every 5 min), H20 BTC moving ±1% in 5 min with β > 1. Each with its native TF and cooldown from the catalogue.

PRD: §11.3 (H09, H10, H11, H14, H20), §2 (long/short ratio). Original task: T18 (part), T17 (part).

**Blocked by:** 30 Tracer: hints engine and signal-derived Hints; 11 Bybit market-wide OI; 13 Candidates and Focus; 28 SR wired through the screener; 29 Liquidations

**Status:** ready-for-agent

- [ ] Each rule unit-tested at threshold edges incl. hysteresis
- [ ] Long/short ratio fetched only for Candidates, within `/futures/data` limits
