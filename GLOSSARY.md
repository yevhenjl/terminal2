# Scalp Terminal

A single-user, read-only market terminal for scalping USDT-M perpetual futures on the 5m timeframe. A server-side screener finds tradeable symbols; the chart exists to verify them by eye. Canonical terms are English (as in code); the Russian UI label follows in «».

## Market scope

**Universe**:
The symbols the screener rates and checks for Breakouts. A symbol needs to be a TRADING USDT-M crypto perpetual with at least 20M 24h turnover, listed for at least 3 days, and warmed up. UI «вселенная».

**Candidate**:
A Universe symbol that has an active Signal in any state, or is in the top 30 by Scalp Rating. It gets the extra, more expensive data: Reversal Setup evaluation, long/short ratio, OI fallback. UI «кандидат».

**Focus**:
The symbols the trader has open on charts (one, or four in 2×2). The server always evaluates them as if they were Candidates. UI «активный символ».
_Avoid_: selected symbol, current symbol

**In Play**:
The ten symbols with the widest 24h range (high / low − 1) among those with at least 5M 24h turnover, listed for at least 3 days. They are likelier to make a big move soon; the list never says to which side. It does not need the Universe. UI «Монеты в игре».
_Avoid_: hot, pump list, signal

**Waking coin**:
A coin whose turnover of the last 60 minutes is at least 10 times its own usual hour (the median of a week) and at least 300K, while its 24h range is still below 25%. The ones from the first group of «Пампы» stand first. It shows early where trading has begun and promises no move: big ones come hardly more often than to other coins of the same range. The list never says to which side. UI «Просыпаются».
_Avoid_: signal, pump, volume spike

**Pump**:
A rise of at least 30% from the lowest low of 48 hours, at least 25 points of it beyond beta × BTC. The tab «Пампы» lists the coins with 3 and more of them in a year; it says how often a Pump and a fall of 25% followed within 7 days in like cases and gives no entry.
_Avoid_: impulse (5% in 5 minutes), breakout

## Events and their delivery

**Market Event**:
A fact the system records once: a Signal raised or changing state, a Reversal Setup changing state, or a Price Alert firing.
_Avoid_: notification, hint

**Price Alert**:
A price level the trader sets that fires a Market Event when price crosses it. UI «алерт».
_Avoid_: signal, notification

**Hint**:
A short message on the chart about a Focus symbol. It is either derived from a Market Event or raised by a standalone hint rule (walls, Fib zone, CVD divergence…). UI «подсказка».
_Avoid_: tip, advice, alert

**Notification**:
The delivery of a Market Event or Hint through a channel (browser, sound, Telegram), with per-channel filters. UI «уведомление».
_Avoid_: alert

## Screener and signals

**Signal**:
A screener finding on one symbol that it is worth looking at now; either an Impulse or a Breakout. UI «сигнал».
_Avoid_: alert (that is a Price Alert), hint

**Impulse**:
A Signal raised when price has moved at least 5% from the 5-minute window's extreme. Every listed symbol with at least 10M 24h turnover is scanned, not just the Universe. UI «Импульс».
_Avoid_: pump, spike; never use "impulse" for a Swing Leg

**Hour Move**:
A move of at least 10% within 60 minutes, up or down, of a coin with at least 3M 24h turnover. It has a row beside the Impulses and a Hint (H33), and is no Signal: the Scalp Rating, the Candidates and the backtest do not see it. UI «1ч», «10% за час».
_Avoid_: impulse (5% in 5 minutes), Pump

**Fall with BTC**:
A coin that fell sharply within one minute (12 of its average 1m candles and at least 1.2%) while BTC fell too, and was still near the low when the minute closed. It raises a Hint (H34) with an entry at once, a take, a stop and ten minutes of time, because this entry held on unseen history; a minute later it is worth nothing. It is no Signal. UI «Падение вместе с BTC».
_Avoid_: impulse, cascade, wick

**Breakout**:
A Signal on the 15m timeframe that price is leaving a consolidation range, long or short; it moves through the states Preparing, Breaking, Confirmed and Failed (UI «Готовится / Пробой / Подтверждён / Ложный пробой»). UI «Пробой».

**Breakout Strength**:
A 0–100 measure of how well-supported a Breakout is (volume, squeeze, touches, OI, taker flow, trend). UI «сила».
_Avoid_: score, signal score

## Scalp Rating

**Scalp Rating (SR)**:
A 0–100 estimate of how suitable a symbol is for a 5m scalp right now; one of the two orders of «Топ для скальпа», the other is move to costs (NATR₅ over the round trip, UI «ход к издержкам»). UI «скальп-рейтинг».
_Avoid_: score, rank

**Direction (d)**:
The side (long or short) a symbol's Scalp Rating is evaluated for. It comes from an active Signal, from a Reversal Setup in Trigger, or from the sign of the last hour's return.

**Direction Mode**:
The hypothesis used when Direction comes from the last hour's return: Momentum (follow it) or Mean Reversion (fade it). UI «режим направления».
_Avoid_: reversal mode

## Reversal Setup

**Swing Leg**:
The last confirmed ZigZag move from point A to point B. It anchors Fib grids, anchored VWAP and Reversal Setups. UI «колено».
_Avoid_: impulse, wave

**Reversal Setup**:
The assessment of whether a strong move (an Impulse or a long Swing Leg) is exhausted, together with the trade plan to fade it. It is in one of four states: Trend Alive, Exhaustion, Trigger and Cancelled. UI «разворот».
_Avoid_: reversal signal, reversal mode

**Exhaustion Score (E)**:
A 0–100 measure of how exhausted the move behind a Reversal Setup is. UI «оценка истощения».

**Trigger**:
A 1m candle close that breaks the last higher low (or lower high) near point B, or a liquidity sweep (H22) at B. A close, never a tick, is the only way a Reversal Setup reaches the Trigger state. UI «триггер».

**Trade Plan**:
The entry, stop, three take-profits, position size and cost-adjusted R:R that the terminal draws for a Reversal Setup or a manual Shift+click. It is displayed only and never executed. UI «план сделки».

**Trade Journal**:
Trade Plans of the manual calculator that the trader recorded; the server follows each to its end and compares it with the same trade on other coins. No order is sent. UI «Журнал».
_Avoid_: signal journal (the `signals` table), backtest

## Chart overlays

**Fib Extension / Fib Retracement**:
The two Fib grid orientations. Extension (the default) puts 1.414–1.618 beyond the move as targets. Retracement mirrors the grid back against the move. UI «Продолжение» / «Откат».
_Avoid_: «Разворот» or «как в TradingView» for the Fib mode

**Wall**:
A price bin of resting limit orders that is abnormally large against its neighbours and against book depth, and that has persisted for at least 30 s. UI «плотность».
_Avoid_: стена, density, cluster

**Pull**:
A Wall whose USDT leaves the book at once while price has not reached its level: taken back, not filled. Repeated Pulls at one level are the terminal's sign of possible spoofing. UI «плотность сняли», «снимали 3 раза».

**Book Source**:
The exchange(s) whose order book feeds walls and the heatmap: Bybit, Binance or Sum. UI «источник стакана».

**HTF Zone**:
A support or resistance band from a higher timeframe (4h/1d/1w), built from swing pivots. UI «зона старшего ТФ».
_Avoid_: level, line

**Sloping Line**:
A straight line of the 4h chart through at least three falling highs or rising lows, whole until a 4h close goes beyond it, then broken. It marks a place, not a side: its return has shown no edge. UI «наклонная».
_Avoid_: trendline, level

**Equal Lows / Equal Highs (EQL / EQH)**:
Two 15m extremes at nearly the same price, untouched since: stops are likely beyond them. A sweep of them (H31) is a wick beyond both and a close back. UI «EQL», «EQH», «равные минимумы / максимумы».
_Avoid_: double bottom, zone

**BOS**:
A close beyond the last swing pivot, up or down; the last one is the side of its timeframe. The chart shows those of 15m. UI «BOS», «слом структуры».
_Avoid_: breakout (that is a Signal), Trigger (1m, of a Reversal Setup)

**Order Block**:
The last 1h candle against a move at the start of it, once the move has made a BOS. UI «Order Block».
_Avoid_: HTF Zone (built from pivots and rated), Wall

**Discount / Premium**:
The lower / upper half of the range of the last 72 closed 1h candles. It says where the price is, not whether to trade. UI «discount», «premium».

**Retest**:
The price leaving what it broke (the level of a confirmed Breakout, or a broken Sloping Line) and coming back to it. It is told in Telegram only and marks a place, not a side. UI «ретест».
_Avoid_: pullback (that is «Откат импульса»), entry

**Zone Strength (S)**:
A 0–10 measure of how reliable an HTF Zone is. UI «сила зоны».
_Avoid_: strength (alone)
