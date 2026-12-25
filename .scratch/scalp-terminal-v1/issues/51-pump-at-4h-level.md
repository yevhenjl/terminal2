# 51: A pump comes to a 4h level

**What to build:** a market-wide signal «Памп дошёл до 4ч уровня» (H28) with a card on any chart, a sound and a browser notification. Yevhen asked on 2026-12-23 whether the terminal signals this; it did only on the open chart with «Уровни: 4ч», and he said to build it.

PRD: §10.9, §11.3 (H28). Not part of the original task list.

**Blocked by:** 09 Impulse, 25 HTF Zones, 30 Hints

**Status:** resolved

- [x] Every coin with an Impulse up, not only the chart's
- [x] The previous 4h High and 4h zones of strength 6 and more
- [x] Sound, notification, «только избранное», a switch in the settings
- [x] The same level at most once an hour, also after a restart
- [x] Counted on the archive of 16–22 December 2026
- [x] Seen on live Binance (from the Mac: the cloud gets 451)

## Comments

- 2026-12-23 · `lib/screener/pump-levels.ts`. Decisions are in `DECISIONS.md`.
- 2026-12-24 · Live on the Mac, about 8 hours: 5 Hints (DIA, FIGHT twice, CYBER, BMT), all confirmed by Binance's candles and trades; one level missed (NOT, which fell more than it rose), fixed after. A click on the card was not seen live.
