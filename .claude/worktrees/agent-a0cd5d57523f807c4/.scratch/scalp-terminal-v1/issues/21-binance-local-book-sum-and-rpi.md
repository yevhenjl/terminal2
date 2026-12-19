# 21: Binance local book, Sum and RPI

**What to build:** Second Book Source. Binance local book in the same worker per the §2 algorithm (buffer `@depth@100ms` on `/public`, 1000-level snapshot, `U ≤ lastUpdateId ≤ u`, `pu` chaining, absolute quantities, rebuild on gap). Book Source switch in the strip header: Bybit / Binance / «Сумма» (default Sum when the symbol is on both, else the one it is on), books summed in USDT per bin, per-exchange coverage boundary. Optional RPI layer from `@rpiDepth@500ms` in its own colour («Показывать RPI»). When `document.hidden`, stop redrawing; on return rebuild from snapshot. Record real BTC/ETH/SOL Binance coverage in `DECISIONS.md`.

PRD: §2 «Локальная книга заявок», RPI, coverage, §6 «Данные», §15 «Видимость вкладки». Glossary: Book Source. Original task: T12 (part).

**Blocked by:** 20 Tracer: Bybit book strip

**Status:** ready-for-agent

- [ ] `pu` gap → book rebuilt within 2 s
- [ ] Sum source on fixture equals Bybit + Binance per bin
- [ ] Hidden tab → visible: book consistent with a fresh snapshot
