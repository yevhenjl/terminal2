# 52: Count of repeated pulls at a Wall

**What to build:** next to a standing Wall, how many times a Wall was pulled at that level over the last 10 minutes, and a Hint (H29) that comes while the order still stands. Yevhen asked on 2026-12-23 whether the terminal notices spoofing; it only told of a Wall after it was gone, and he said yes to a counter of repeats.

PRD: §6 «Поиск плотностей», §11.3 (H29). Not part of the original task list.

**Blocked by:** 22 Walls, 32 Book Hints

**Status:** resolved

- [x] Pulls are counted per price level, also of Walls that stood less than 30 s; a zoom or a resync keeps the count
- [x] The strip's label and tooltip carry the count
- [x] H29 at a standing Wall, with its switch, sound and severity in the settings
- [x] Counted on live Bybit books
- [ ] Seen in the terminal on live Binance and Bybit (from the Mac: the cloud gets 451 / 403)

## Comments

- 2026-12-23 · `lib/book/pull-history.ts`. Decisions are in `DECISIONS.md`.
