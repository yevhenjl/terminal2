// Every threshold and parameter from PRD Appendix B. Modules import these and never
// hard-code numbers; user overrides from the server `settings` table go on top.
//
// Keys named in App. B keep their App. B names. Keys added here carry their unit:
// `Pct` percent (5 = 5%), `Bps` basis points, `Usdt` USDT, `Sec` / `Ms` / `Min` / `H`
// time, `Atr` a multiple of ATR, `Bars` candles, `Frac` a fraction (0.2 = 20%).
// Scalar strings use `as` to widen to the canonical App. A type, so user overrides fit.

import type {
  BookSource,
  BreakoutState,
  HtfTF,
  RatingRow,
  ReversalComponents,
  Settings,
  Severity,
  TF,
} from "@/lib/types";

type RatingWeights = RatingRow["components"];
type ReversalWeights = Record<keyof ReversalComponents, number>;

/** Size threshold = max(minUsdt, turnoverMult × average 1m turnover over the last turnoverAvgMin minutes). */
export type TurnoverThreshold = {
  minUsdt: number;
  turnoverMult: number;
  turnoverAvgMin: number;
};

// Shared by `fee` and `backtest.feeBps`, so one change keeps both in step
const FEE = { takerBps: 5, makerBps: 2 } as const;

export const DEFAULTS = {
  chart: {
    defaultTf: "5m" as TF,
    // Symbol shown on the very first start, before the trader has opened another (PRD §5)
    defaultSymbol: "BTCUSDT",
    historyBars: 1000,
    // Default zoom (PRD §5): the last ~150 candles plus ≈12 bars of right offset for the book strip and Fibo labels
    visibleBars: 150,
    rightOffsetBars: 12,
    // PRD §5: candles of the other timeframes of a symbol are cached for 60 s
    tfCacheSec: 60,
    // PRD §5 step 5: scrolling left past this many bars from the oldest loaded candle loads more history
    olderTriggerBars: 50,
    olderPageBars: 500,
    // A jump to a moment far back (a trade of a backtest) loads all the candles up to it at once: pages of the most candles
    // that still cost weight 5, so many at a time
    jumpPageBars: 1000,
    jumpParallel: 6,
    // Relative heights of the candle, volume and OI panes; the separators can be dragged (PRD §8)
    panes: { stretch: [6, 2, 2] as readonly number[] },
    // Volume pane «Дельта» / «CVD» (PRD §8): where CVD starts by default, and how far the kline delta of a closed
    // candle may be from the sum of its aggTrades, in % of its quote volume, and still count as a match
    cvdAnchor: "firstVisible" as Settings["cvdAnchor"],
    deltaCheckTolerancePct: 0.5,
  },

  // Open Interest pane (PRD §8)
  oi: {
    // `openInterestHist` returns at most 500 points a request and only the last 30 days exist
    pageSize: 500,
    historyDays: 30,
    // `/fapi/v1/openInterest` poll of the active symbol
    livePollSec: 10,
    // Legend: change of OI over this many candles, in %
    deltaCandles: [1, 3, 12] as const,
  },

  // Bybit V5, the required secondary source for OI (PRD §2, ADR-0001)
  bybit: {
    // `instruments-info` (mapping Binance ↔ Bybit) is refreshed as rarely as exchangeInfo
    instrumentsCacheMin: 60,
    instrumentsPageSize: 1000,
    // `/v5/market/open-interest` returns at most 200 points a request
    oiPageSize: 200,
    // Bybit asks for a ping every 20 s; 15 keeps the pong inside the 20 s watchdog even on a quiet connection
    pingSec: 15,
    // A symbol whose ticker sent nothing for this long counts as unavailable (a lost or rejected subscription)
    staleSec: 60,
    // Topics per subscribe command; one connection carries at most topicsPerConnection topics, so its
    // `args` stay well under Bybit's 21 000 characters
    subscribeChunk: 10,
    topicsPerConnection: 300,
    // Window of the «изменение OI за 15 мин» column (PRD §10.2); a sample is kept every minute
    oiChangeMin: 15,
    // Samples are kept for the longest window read from them: ΔOI over the leg of a Reversal Setup, 12 candles and the
    // forming one (§10.7); the scalp rating's s_flow reads 1 h (§10.6)
    oiSampleKeepMin: 75,
    // Background loads (instruments) may wait; a chart request must not hang on a blackholed Bybit
    restTimeoutMs: 10_000,
    requestTimeoutMs: 3000,
  },

  // Binance REST adapter (PRD §2)
  rest: {
    exchangeInfoCacheMin: 60,
    // `ticker/24hr` for all symbols: the asset list's start-up numbers (PRD §9)
    tickers24hCacheSec: 30,
    // `fundingInfo` changes rarely (PRD §2: cached 1 h)
    fundingInfoCacheMin: 60,
    // Back-off after HTTP 429/418 when Binance sends no Retry-After
    defaultBackoffSec: 60,
    // Binance IP limits (PRD §2): `exchangeInfo.rateLimits` overrides these at runtime
    weightLimit1m: 2400,
    // Share of that limit the app may spend in any 60 s window (PRD §15: «не более 50% лимита»)
    budgetFrac: 0.5,
    // `/futures/data/*` weighs 0 but has its own cap: 1000 requests per 5 minutes
    futuresData: { limit: 1000, windowSec: 300 },
    // Ban length when a 418 carries no Retry-After (Binance bans start at 2 minutes)
    banDefaultSec: 120,
    // Exchange clock offset via /fapi/v1/time (PRD §2); warn above clockWarnMs
    clockSyncMin: 10,
    // Requests per sync (weight 1 each); the shortest round trip gives the offset
    clockSamples: 5,
    clockWarnMs: 1000,
  },

  book: {
    snapshotLimit: { binance: 1000, bybit: 10_000 },
    rangePct: 3,
    wall: {
      zRobust: 4,
      persistSec: 30,
      // N_b >= max(minUsdt, medianMult × median non-zero bin within ±medianBandPct)
      medianMult: 5,
      medianBandPct: 1,
      minUsdt: 25_000,
      // a Wall missing from a frame keeps its age if it is back within this (the 100 ms book flickers at the thresholds)
      graceSec: 2,
      // «снята» (PRD §6): a confirmed Wall gone while mid was more than pulledFarPct away, with less than pulledFrac of
      // its USDT left in its range, is labelled for pulledShowSec
      pulledFarPct: 0.1,
      pulledFrac: 0.5,
      pulledShowSec: 5,
      // Pulls of a level over the last windowMin, of Walls that had stood minAgeSec: a quick spoof does not wait for persistSec.
      // From minPulls on the label of a Wall standing there says so, and H29 comes
      repeat: { minAgeSec: 5, windowMin: 10, minPulls: 3 },
      // sum labels only on Walls whose bar is at least this long (bins are ≈ 4 px high by design, PRD §6)
      labelMinPx: 10,
      colors: { bid: "#00e5b0", ask: "#ff3d5a", pulled: "#ffb74d" },
      // ATR(n) of the chart timeframe for the distance of a Wall; average 1m turnover over this many minutes for the absorb time
      atrPeriod: 14,
      turnoverMin: 60,
    },
    // «Дисбаланс стакана» (PRD §6) in the top bar, bands ±x% of mid
    imbalance: { bandsPct: [0.5, 1] as readonly number[] },
    minNonzeroBins: 20,
    // `sum` when the symbol is on both exchanges, otherwise the one it is on
    source: "sum" as BookSource,
    // The strip right of the candles (PRD §6 «Отрисовка»): 140–180 px wide, a bin ≈ 4 px high, redrawn ≤ 5 times a second
    strip: {
      widthPx: 160,
      // free space kept between the last candle and the strip by the default zoom
      gapPx: 8,
      binPx: 4,
      redrawMs: 200,
      scale: "sqrt" as Settings["bookScale"],
      // `rpi`: the Binance RPI layer (PRD §2 «Показывать RPI»), drawn as the end of its side's bar
      colors: { bid: "#26a69a", ask: "#ef5350", coverage: "#9aa0a6", rpi: "#b388ff" },
      // height of the strip header with the Bybit / Binance / Сумма switch; the status lines start below it
      headerPx: 20,
      // PRD §15: back from a tab hidden at least this long, the books are rebuilt from fresh snapshots
      rebuildAfterHiddenMs: 2000,
      alpha: 0.5,
      coverageDash: [4, 4] as readonly number[],
    },
    // «Тепловая карта стакана во времени» (PRD §6): a column a second of `bins` bins of `stepPct` % of the price at open
    // (±3% of mid), 3600 columns = 60 min in one Float32Array (≈ 1.7 MB); each candle shows the per-bin average over its
    // seconds. Brightness: log of the sum normalised to the `percentile` of the visible area; bids blue → green, asks
    // yellow → red, opacity ≤ maxAlpha. The page asks for it every `redrawMs`
    heatmap: {
      stepPct: 0.05,
      bins: 120,
      columns: 3600,
      sampleMs: 1000,
      redrawMs: 1000,
      percentile: 0.99,
      maxAlpha: 0.6,
      colors: {
        bid: [[41, 98, 255], [0, 230, 118]] as readonly (readonly [number, number, number])[],
        ask: [[255, 235, 59], [255, 23, 68]] as readonly (readonly [number, number, number])[],
      },
      // on by default for 5m only (PRD §6), `T` switches it for the shown timeframe
      tfs: { "1m": false, "5m": true, "15m": false, "1h": false, "4h": false } as Record<TF, boolean>,
    },
    // Bybit `orderbook.full` sync (PRD §2): a snapshot older than the stream is asked again after this pause; a book
    // that is not live this long after its last snapshot request starts over (the PRD's «пересобирается за 2 с»)
    bybit: {
      snapshotRetryMs: 300,
      resyncSec: 2,
      // A snapshot request that has not answered by then is dropped and made again. Live on a home line the ~0.8 MB
      // BTCUSDT snapshot took 0.4–2 s, so a 2 s cut would throw away answers that were about to arrive
      snapshotTimeoutSec: 5,
      // Mapping or snapshot failed (Bybit down): try again after this
      retrySec: 5,
    },
    // Binance local book (PRD §2 «Локальная книга заявок»): the same timings as Bybit; the 1000-level snapshot weighs 20
    // and comes in well under a second, so the 2 s rebuild of the ticket holds
    binance: {
      snapshotRetryMs: 300,
      resyncSec: 2,
      snapshotTimeoutSec: 5,
      retrySec: 5,
      // REST weight of `/fapi/v1/depth` and `/fapi/v1/rpiDepth` at limit 1000
      snapshotWeight: 20,
      // stale snapshots in a row: the pause before the next one doubles from snapshotRetryMs up to this
      staleRetryMaxMs: 5000,
      // the price moved toward a coverage edge (BTC's 1000 levels reach ≈ ±0.27%): once half the room to it is used up,
      // the book starts over from a new snapshot, at most every edgeResyncSec; checked at most every edgeCheckMs
      edgeRoomFrac: 0.5,
      edgeResyncSec: 30,
      edgeCheckMs: 1000,
    },
  },

  fib: {
    levels: [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.414, 1.618, 2, 2.618],
    zones: {
      highlight: [1.414, 1.618],
      emphasized: [1.0, 2.0, 2.618],
    },
    // §7 «Якорь По колену»: ZigZag reversal θ = 1.5·ATR(14); a Swing Leg shorter than 2·ATR gives way to the one before
    zigzag: { atrMult: 1.5, atrPeriod: 14, minLegAtr: 2 },
    // §7 «Крайние случаи»: a candle with R < 0.15·ATR(14) or R < 3 ticks is a doji; the grid takes the nearest
    // adequate candle before it, looking back at most maxLookback candles
    doji: { atrFrac: 0.15, atrPeriod: 14, minTicks: 3, maxLookback: 50 },
    // «Откат импульса»: levels of the pullback after an Impulse, as they were tested. The leg begins at the extreme of the
    // beforeMin minutes before the Signal and holds for liveMin; the history is both and the Impulse's own 5 minutes
    pullback: { levels: [0.382, 0.5, 0.618], beforeMin: 60, liveMin: 240, historyMin: 310, color: "#4dd0e1", grabPx: 5 },
    // How long the 1.414–1.618 fill blinks after the price entered the zone, and the blink period
    flashMs: 1500,
    blinkMs: 250,
    // §7 opacities: zone fill ~15% (brighter while blinking), emphasized levels (1, 2, 2.618) and the rest
    alpha: { zone: 0.15, zoneFlash: 0.4, emphasized: 0.6, level: 0.4, leg: 0.9 },
    // §7 item 4: the Swing Leg A–B is drawn dashed (dash, gap in px)
    legDash: [6, 4],
    // width of the column of «1.618 — 102.83» at the right edge; the labels of the Trade Plan keep off it
    labelColumnPx: 92,
    // An `Alt+click` this far above the High or below the Low still counts as a click on the candle
    clickSlackPx: 4,
    // §4 colors: 1.414 / 1.618 accent, the rest muted grey
    colors: { accent: "#f5c518", level: "#9aa0a6" },
  },

  screener: {
    // The last times without prices that `/api/health` tells of
    gapsKept: 20,
    // The page tells of a time without prices from minMin on, for showMin after it: the longest window of the lists is an hour
    gapNotice: { minMin: 2, showMin: 60 },
    // Per-second price ring per symbol (PRD §3): 360 points hold the 5m window plus a minute of slack
    priceBufferSec: 360,
    // Window of the «изменение за 5m» column of the asset list (PRD §9)
    change5mSec: 300,
    // Pause before a failed exchangeInfo / 24h load is tried again
    loadRetrySec: 5,
    breakout: {
      lookback: 20,
      atrPeriod: 14,
      nearAtr: 0.3,
      confirmRvol: 1.5,
      falseAtr: 0.25,
      // §10.3 «Пробой»: price beyond the level by this much ATR (a buffer against one-tick pokes)
      breakAtr: 0.1,
      // §10.3 touches: candles of the N whose high (low) is within touchAtr × ATR of H_N (L_N); at least minTouches
      touchAtr: 0.25,
      minTouches: 2,
      // §10.3 consolidation: (H_N − L_N) / ATR ≤ rangeAtr, or Squeeze ≥ squeezeMin
      consolidation: { rangeAtr: 6, squeezeMin: 0.75 },
      // §10.3 Squeeze = 1 − PercentRank₁₀₀(BBW₂₀), RVOL = V̂ / SMA₂₀(V), trend vs EMA50
      bbwPeriod: 20,
      squeezeRankPeriod: 100,
      rvolPeriod: 20,
      trendEmaPeriod: 50,
      // §10.3 «Подтверждён» holds this many 15m candles; «Ложный пробой» counts within failWithinBars of the break
      confirmedHoldBars: 2,
      failWithinBars: 2,
      // §10.3 «Ложный пробой» is shown this long, then removed
      failedShowMin: 5,
      // §10.3 «перегрет»: body of the breakout candle above this many ATR
      overheatBodyAtr: 3,
      // A «Готовится» row whose condition lapses stays this long before it is removed (no flicker on the 0.3 ATR edge)
      preparingGraceSec: 60,
      // §10.3 Breakout Strength weights (sum 100); the OI term uses ΔOI over oiChangeMin minutes (3 candles of 15m)
      strength: { rvol: 30, squeeze: 20, touches: 15, oi: 15, taker: 10, trend: 10 },
      strengthScale: { rvolMinus1: 2, touches: 4, oiPct: 3, takerShare: 0.15 },
      oiChangeMin: 45,
      // After a restart the Signals still open in the journal are taken back (no second `raised`): lines up to
      // restoreLookbackMin old are read (a «Готовится» row has no lifetime limit, so this is only a safety cap),
      // and a taken-back row waits restoreWaitMin for its symbol to warm up before it ends
      restoreLookbackMin: 24 * 60,
      restoreWaitMin: 5,
    },
    // §10.1 Universe: what the Breakout and (later) the scalp rating scan
    universe: {
      minQuoteVol24h: 20_000_000,
      minListingDays: 3,
      // Membership is recomputed this often from the live 24h turnover
      refreshSec: 60,
      // A symbol that left the Universe keeps its candles and kline streams this long, so a turnover dip does not cost a new warm-up
      keepDroppedMin: 60,
    },
    // §10.3 live candles: `kline_15m` and `kline_5m` on two `/market` connections, SUBSCRIBE in batches of
    // subscribeChunk streams with at least subscribeGapMs between commands
    klines: { subscribeChunk: 200, subscribeGapMs: 150 },
    impulse: {
      pct5m: 5,
      // An active row goes grey only below this: with one threshold a row went active and grey 4.4 times a Signal, two thirds of the times for
      // less than 10 s (24–31 December 2026)
      releasePct: 4,
      repeat: { minIntervalMin: 15, stepPct: 2.5 },
      // §10.2: M₅ and R₅ look back this far; the extremes come from sliding-window min/max deques
      windowSec: 300,
      // §10.2: a signal stays in the table this long after its condition stops, greyed out
      tailMin: 10,
      // §10.2 cold start: `klines?interval=1m&limit=6` per symbol fills the price buffer at once
      // 61 candles fill the hour of `hourMove` too, at the same weight of 1 as the six of the Impulse
      coldStart: { interval: "1m" as TF, limit: 61 },
      // §10.2 «Волатильность»: by default the move is measured from the window's extreme to the current price
      mode: "move" as Settings["impulseMode"],
    },
    // §10.2.1 «10% за час», beside the Impulse: slow moves of coins that need not reach its 10M. With both, 53% of the pumps and
    // dumps of 20% were told of before their top or bottom, with the Impulse alone 34% (`.scratch/pump-wakeup/RESULTS2.md`)
    hourMove: { pct: 10, windowSec: 3600, minQuoteVol24h: 3_000_000, tailMin: 10, repeatHours: 24 },
    // «Ретест» of the level of a confirmed Breakout, for Telegram only (PRD §13.2). Distances in the ATR(15m) frozen with
    // the Breakout: left by leaveAtr in the direction of the break, then back within nearAtr; dropped by failAtr back
    // through the level, or `hours` after the confirmation
    levelRetest: { leaveAtr: 0.35, nearAtr: 0.15, failAtr: 0.4, hours: 4 },
    // The same for the broken 4h Sloping Lines of the Universe, with the thresholds of `levels.sloping`. Candles are asked
    // for this long after a 4h period opens, this many coins at a time, again retrySec after a failure; a line that was
    // told is remembered for memoryHours (a broken line lives 48)
    slopingRetest: { reloadDelaySec: 60, concurrency: 4, retrySec: 300, memoryHours: 72 },
    // So many Breakouts of one side confirmed by the same 15m candle are one move of the market: the tab folds them (§10.4)
    breakoutPack: { minCoins: 4 },
    // §10.2.2 «Падение вместе с BTC» (H34). The rule is the one tested on history (`.scratch/btc-fall/RESULTS.md`): a change of any
    // number down to `exitMin` makes `tested` wrong
    btcFall: {
      // The depth: so many average 1m candles of the `atrBars` before the minute, and no less than minDepthPct
      atrBars: 60, atrTimes: 12, minDepthPct: 1.2,
      // The low has to go through the level by throughPct, the close to stay at least closeShare of the depth down
      throughPct: 0.02, closeShare: 0.8,
      btcPct: 0.12, minQuoteVol24h: 3_000_000,
      stopDepths: 4, exitMin: 10,
      // The deepest of a minute; a coin again only after repeatMin
      showTop: 5, repeatMin: 30,
      // What the prices of the stream, one a second, have to show before the candles are asked for: a little less than the rule,
      // they miss the extremes between two seconds. In a fall of the whole market the deepest maxRequests coins, weight 1 each
      look: { movePct: 0.9, btcPct: 0.08, maxRequests: 40, concurrency: 10, timeoutMs: 5000 },
      // The edge is gone a minute later: a message that waited longer is not sent
      telegramStaleMin: 1,
      // What the test gave after costs over 2025 and 2026, with showTop coins a minute: the mean, how many of ten made money, the worst, how
      // many there were (`.scratch/btc-fall/RESULTS.md`, «2025 год»)
      tested: { meanPct: 0.5, winsOfTen: 7, worstPct: -54, n: 558 },
    },
    // H28 «Памп дошёл до 4ч уровня» (§10.9): coins that rise 5% in 5 minutes: an Impulse up in the table, its tail included, or a rise under the row of a larger fall
    pumpLevels: {
      htf: "4h" as HtfTF,
      // one below the 500 of the chart: the request costs 2 of the weight limit instead of 5
      historyBars: 499,
      minZoneStrength: 6,
      // the 4h candles are asked for this long after the period opens (its closing kline is final by then), again after a failure
      reloadDelaySec: 5,
      retrySec: 15,
      // an Impulse first seen this long after it was raised was taken back from the journal
      restoredSec: 5,
      // a rise of 5% whose coin has the row of a larger fall is watched this long after it was last 5%: enough
      // for its 4h candles to load unless the REST budget is spent
      riseKeepSec: 30,
      // the price this far above a level, %, has «gone past» it rather than «come to» it (words only)
      pastPct: 1,
      // the same level (or one that overlaps it) is not told again for so long
      repeatMin: 60,
    },
  },

  impulse: {
    // Impulse scans wider than the Universe: no listing-age or warm-up filters
    minQuoteVol24h: 10_000_000,
  },

  // SSE `/api/stream` (PRD §3, §10.5)
  stream: { tickersMs: 1000, heartbeatSec: 15 },

  // Right-column asset list (PRD §9)
  assets: {
    // Hide symbols below this 24h turnover
    minQuoteVol24h: 10_000_000,
    // Price cell highlight after a change
    flashMs: 300,
    rowHeightPx: 28,
    // Rows rendered beyond the visible ones while scrolling
    overscanRows: 12,
  },

  // §10.8 «Монеты в игре»: the definition is the one tested on history (DECISIONS.md, 2026-12-23). A change of any number
  // here makes the shares quoted above the list wrong
  inPlay: {
    showTop: 10,
    minQuoteVol24h: 5_000_000,
    minListingDays: 3,
    // Gold, indices and currencies among the crypto perpetuals: they were not in the test
    exclude: ["XAUTUSDT", "PAXGUSDT", "BTCDOMUSDT", "DEFIUSDT", "USDEXUSDT", "USDBRLUSDT"] as readonly string[],
    recalcSec: 5,
    // A symbol without a single tick this long while the others trade is halted or delisted: its range is frozen
    silentMin: 5,
    // What the test gave: how often price went at least movePct up or down from where it was within `hours`:
    // the listed ten, and any coin that passes the same floors
    tested: { movePct: 12, hours: 4, topPct: 32, anyPct: 3.7 },
  },

  // «Просыпаются» (PRD §10.11): the rule is the one tested on history (`.scratch/waking-coins/RESULTS.md`). A change of any number of
  // it makes the shares quoted above the list wrong. Gold and indices are left out as in `inPlay.exclude`
  waking: {
    // Turnover of the last 60 minutes, to the coin's median hour of the last week; a coin in the list stays down to leaveTimes
    minTimes: 10, leaveTimes: 7, minHourTurnover: 300_000,
    // Past this 24h range it has already gone: «Импульс» and «Монеты в игре» show it
    maxRangePct: 25,
    baseHours: 168, minBaseHours: 144,
    showTop: 30,
    recalcSec: 5,
    // The usual hours come from the candles of «Пампы»: so many coins are read per recalculation, each again after refreshMin
    refreshPerStep: 60, refreshMin: 10,
    // An hour of yesterday from this many usual ones is asked for by the minute: spread evenly, a burst in it would come back as
    // a false one 24 hours later. No more than loadPerStep requests of weight 1 per recalculation
    unevenTimes: 2, loadPerStep: 20,
    // Samples this many minutes too old still do; after a longer gap in the stream the last hour is loaded again
    gapMin: 2,
    // To the chat: a coin of the first group of «Пампы» as soon as it is listed (12 a day on history), any other from minTimes
    // (17 a day): by then both go 12% and more within a day in 3 cases of 10, the first ones because they always move that much.
    // Never a flood when the whole market moves
    telegram: { strongMinTimes: 10, minTimes: 20, repeatHours: 24, maxPerHour: 10 },
    // What the test gave: how often price went at least movePct up or down from where it was within `hours`: a coin new in the
    // list against coins of the same 24h range that trade as usual, and the same two for the first group of «Пампы»
    tested: { movePct: 12, hours: 24, listedPct: 23, usualPct: 21, strongPct: 31, strongUsualPct: 32 },
  },

  // «Пампы» (PRD §10.10): what counts as a pump, who is listed and who comes first. The shares in `config/pump-model.json` hold
  // for these numbers only: they change together (`data/pumps/scripts/PLAN.txt`)
  pumps: {
    // A pump: from the lowest low of windowH hours up by minRise, and by minExcess more than beta × BTC (beta kept in betaRange)
    windowH: 48, minRise: 0.3, minExcess: 0.25, betaRange: [1, 3], minQuoteVol24h: 3_000_000,
    // It is over after quietH hours without a new high, or when it gave back `giveBack` of the rise
    quietH: 72, giveBack: 0.5,
    keepDays: 365,
    minPumps: 3,
    // The first group: at least minPumps pumps of strongRisePct and more, and daily returns that hardly follow BTC's
    strongRisePct: 50, strongMaxCorr: 0.3,
    // Calm: the last pump began more than sinceDays ago and the price is within `move` (log) of where it was 7 days ago
    calm: { sinceDays: 7, move: 0.15 },
    // Below this turnover and with fewer hourly candles in 45 days there is no forecast
    forecast: { minQuoteVol24h: 100_000, minHours: 1000 },
    zones: { minStrength: 3, bars: 499 },
    // Hourly candles: the first look after the start, then once an hour; at most this REST weight a minute
    startDelaySec: 20, refreshAfterHourSec: 40, weightPerMin: 400,
    // A round ends when Binance asks to wait or after maxFailures coins in a row, and goes on from there after retrySec. The list
    // is made for the newest hour that listShare of the coins have, those silent for goneDays (delisted) aside; volume growth
    // needs growthDays of candles
    retrySec: 120, maxFailures: 3, listShare: 0.9, goneDays: 3, growthDays: 37,
    // Token unlocks, from the daily circulating supply on CoinGecko: a jump of minJump that is still there a week later. A coin
    // with minGaps gaps of a month between them has a rhythm, and the next unlock is shown showDays ahead. CoinGecko shows an unlock
    // about lagDays late (23 dates compared with the calendars of the sites, 26 December 2026). A coin is asked for
    // once in checkDays, one not found there after a day, with pauseMs between requests: under 5 000 of the 10 000 a month of the
    // free key. An estimate within sameDays of a written date is the same unlock
    unlocks: { minJump: 0.01, mergeDays: 5, monthDays: [27, 34], minGaps: 3, lagDays: 1, showDays: 14, checkDays: 7, sameDays: 7, pauseMs: 1500, priceMatch: 0.12 },
  },

  candidates: {
    topSr: 30,
    // §10.3 OI fallback for Candidates (and Focus) without a Bybit contract: `openInterestHist` period=5m limit=13
    // (one hour of 5m points, enough for ΔOI over 15 and 45 minutes), read once per 5m period
    oiFallback: {
      period: "5m" as TF,
      limit: 13,
      // Share of the `/futures/data/*` cap (1000 per 5 min) the fallback queue may spend; the rest stays for the chart's OI pane
      maxFrac: 0.5,
      // The queue also stops while the whole IP (charts included) is this close to the cap
      reserve: 50,
      // Binance publishes a period's point a few seconds after it closes; ask this long after the boundary
      publishDelaySec: 10,
      // A symbol whose answer did not bring the new point yet (or failed) is asked again after this
      retrySec: 30,
      // Requests in flight at once
      concurrency: 2,
      // A newest point older than this reads as «no data» (Binance stopped answering for the symbol)
      staleMin: 15,
      // H09 and H10 set the OI against the price of the same minutes, so their point may be only about one period old
      // (5 min, the publish delay and a retry)
      hintMaxAgeMin: 7,
    },
    // Long/short ratio of the same symbols for H14 (§2): `globalLongShortAccountRatio` limit=1, once per 5m period.
    // Its share of the `/futures/data/*` cap comes on top of the OI fallback's; both stop at the same `reserve`
    longShort: {
      period: "5m" as TF,
      maxFrac: 0.2,
      reserve: 50,
      publishDelaySec: 10,
      retrySec: 30,
      concurrency: 2,
      staleMin: 15,
    },
  },

  // §3: the browser reports the symbols on its charts; the server forgets a report after ttlSec, so the
  // browser repeats it every refreshSec (and when the tab becomes visible: a hidden tab's timers may run only once a
  // minute). maxSymbols covers the 2×2 layout with room to spare; at most maxClients pages are kept (oldest go first)
  focus: { ttlSec: 60, refreshSec: 20, maxSymbols: 8, maxClients: 32 },

  warmup: {
    limits: { "15m": 200, "5m": 300 } satisfies Partial<Record<TF, number>>,
    // Warm-up REST requests use at most this share of the Binance weight limit (2400/min; never above rest.budgetFrac),
    // so ~2000 weight for ~500 symbols spreads over about 3 minutes (§10.3)
    maxWeightFrac: 0.5,
    // What the warm-up itself spends per minute: 0.3 × 2400 = 720 weight, ~180 symbols a minute, so ~500 symbols
    // take ~3 minutes and the rest of the 50% budget stays free for the chart's own requests (§10.3)
    paceFrac: 0.3,
    // Requests in flight at once
    concurrency: 2,
    // Progress and X-MBX-USED-WEIGHT-1M are logged this often while a warm-up runs
    logSec: 10,
    // Pause after a failed request (REST down, 429) before the symbol is tried again
    retrySec: 10,
  },

  rating: {
    minQuoteVol24h: 20_000_000,
    maxSpreadBps: 10,
    // Trapezoid over 5m NATR: 0 at/below zeroBelowPct, 1 on [fullFromPct, fullToPct], 0 at/above zeroAbovePct
    natr5: { zeroBelowPct: 0.15, fullFromPct: 0.35, fullToPct: 1.0, zeroAbovePct: 3 },
    weights: {
      eff: 20,
      cost: 15,
      act: 15,
      setup: 15,
      liq: 10,
      vol: 10,
      flow: 10,
      ind: 5,
    } satisfies RatingWeights,
    // SR points SUBTRACTED from the sum when the penalty applies (positive numbers)
    penalties: {
      overheat: 15,
      crowdedFunding: 10,
      fundingSoon: 5,
      chop: 10,
    },
    // Penalty conditions (§10.6 step 4)
    crowdedFunding8hPct: 0.05,
    fundingSoonMin: 3,
    chopPeriod: 14,
    chopThreshold: 61.8,
    // Overheat: |close − EMA(overheatEmaPeriod) on 5m| > overheatAtr × ATR5
    overheatAtr: 3,
    overheatEmaPeriod: 20,
    emaAlpha: 0.3,
    recalcSec: 5,
    // §10.6 step 5: a row moves past its neighbour only when its smoothed SR is more than this many points higher;
    // the window shows the first showTop rows
    rankHysteresis: 2,
    showTop: 50,
    // The first of the other order, move to costs, go with them, whatever their SR
    showMoves: 20,
    // The age of the side: a younger one than freshMin is shown pale, its changes are counted over windowH
    side: { freshMin: 30, windowH: 4 },
    // `rating_snapshots` (50 rows a minute, ~70 MB a day) keeps this many days; older rows are deleted once an hour
    snapshotRetentionDays: 30,
    // A symbol missing from a recalculation (a stale tick, a spread blip) keeps its EMA this long
    smoothingGraceSec: 60,
    // §10.6 step 1: no price tick for this long excludes the symbol (no rating on stale data)
    staleTickSec: 30,
    // §10.6 data: `!bookTicker` spread median over this window; a symbol sends one update every ~5 s
    spreadWindowMin: 5,
    // `fundingInfo` (funding interval per symbol) is reloaded this often (PRD §2: cached 1 h)
    fundingInfoRefreshMin: 60,
    // Feature windows on 5m candles: ER₁₂ and the hour (12 candles), ATR / NATR / CHOP over 14, β over 288 (24 h)
    erBars: 12,
    hourBars: 12,
    atrPeriod: 14,
    betaBars: 288,
    // RVOLᵗᵒᵈ: mean 1h turnover of the same UTC hour over the last todDays days (1h klines, reloaded once a UTC day)
    todDays: 14,
    // β and RS are measured against this symbol
    benchmark: "BTCUSDT",
    // §10.6 step 3 component scales: c((x − from) / span) and friends
    scales: {
      eff: { from: 0.15, span: 0.45 },
      cost: { from: 0.5, span: 0.4 },
      act: { from: 1, span: 2 },
      liq: { floorUsdt: 20_000_000, ceilMult: 50 },
      flow: { oiPct: 5, oiShare: 0.6, cvdShare: 0.4 },
      ind: { rsPct: 2 },
    },
    // s_setup: Breakout state multiplier × Breakout Strength / 100; an Impulse gives a flat value
    setup: { confirmed: 1, breaking: 0.8, preparing: 0.6, impulse: 0.5 },
    // `auto` behaves as `momentum` until the first backtest picks a mode
    directionMode: "auto" as Settings["directionMode"],
  },

  reversal: {
    // Normalised to 100 at runtime; there is no book component (ADR-0002)
    weights: {
      vwap: 15,
      ema: 10,
      climax: 15,
      flow: 15,
      oiFunding: 10,
      liq: 10,
      level: 10,
      candle: 5,
      btc: 5,
    } satisfies ReversalWeights,
    // The event (§10.7): an Impulse, or a 5m leg A → B of at least minLegAtr·ATR₅ that took at most maxLegBars
    // candles. A Setup begins only while B is younger than freshMin
    leg: { minAtr: 3, maxBars: 12, atrPeriod: 14, freshMin: 15 },
    // «Истощение» from exhaustionMin on; back to «Тренд жив» below trendAliveBelow, or while the OI has grown by
    // trendOiRisePct since A and the CVD makes new highs with the price. Between the two the state stays as it was
    exhaustionMin: 60,
    trendAliveBelow: 40,
    trendOiRisePct: 1,
    // Conditions of the components of E. `vwap`: 0 at fromSigmas, rising to the full weight at fullSigmas
    vwap: { fromSigmas: 1.5, fullSigmas: 2.5 },
    ema: { period: 20, minAtr: 3 },
    // peak RVOL of the leg, and the part of the peak the last fadeBars closed candles after it may still have
    climax: { minRvol: 4, rvolPeriod: 20, fadeFrac: 0.6, fadeBars: 2 },
    takerShare: 0.5,
    // ΔOI over A → B: full weight from −fallPct on; crowdedShare of it when the OI rose by risePct and the funding per
    // 8 h is past funding8hPct on the side of the move
    oiFunding: { fallPct: 1, risePct: 3, funding8hPct: 0.03, crowdedShare: 0.5 },
    // a cascade (`liq.cascade`) within nearTopMin of B that fell below fadeFrac of its peak within fadeSec
    liq: { fadeFrac: 0.2, fadeSec: 120, nearTopMin: 5 },
    // B inside an HTF Zone of minStrength, within nearPct of the previous day's High / Low, or in this Fib zone of the leg before
    level: { minStrength: 6, nearPct: 0.2, fib: [1.414, 1.618] as readonly [number, number] },
    candle: { wickFrac: 0.5 },
    btc: { minutes: 15, maxPct: 0.5 },
    // Trigger = structure break confirmed by a close on this timeframe, at least minPullbackAtr·ATR₅ away from B. Without a
    // higher low in the leg (a straight move) the level is the lowest Low of the last straightBars 1m candles up to the top.
    // structureBars: how many 1m candles the structure is read from. A close counts for closeFreshSec
    triggerTf: "1m" as TF,
    trigger: { minPullbackAtr: 0.3, straightBars: 3, structureBars: 300, closeFreshSec: 10 },
    // «Отмена»: B passed by this much ATR₅ after the Trigger, or so many minutes in «Истощение» (since the last new B) without
    // one. The row stays showMin, and so does a plan that ended in another way; the same leg may start a new Setup
    // reraiseSec after it, once it has gone past B again
    cancel: { newExtremeAtr: 0.2, noTriggerMin: 30, showMin: 5, reraiseSec: 60 },
    // So long after a start of the server the levels and BTC's 15 minutes are only late, not without data
    settleMin: 15,
    // A symbol that is no longer in Focus or a Candidate, or has no candles, keeps its Setup this long
    keepMin: 5,
    // SL buffer = max(atr × ATR5, ticks × tickSize, spread)
    slBuffer: { atr: 0.25, ticks: 3, includeSpread: true },
    maxStopAtr: 2,
    // Fib retracements of A → B for TP1…TP3; tpFallback takes over where the price is already past a take's own levels
    tpFib: [0.382, 0.5, 0.618] as readonly [number, number, number],
    tpFallback: [0.382, 0.5, 0.618, 0.786, 1] as readonly number[],
    // A take behind an HTF Zone of minStrength is moved to so many ticks before it
    tpZone: { minStrength: 6, ticksBefore: 2 },
    // Bin of the leg's POC, a multiple of ATR5
    pocBinAtr: 0.1,
    minRrNet: { tp1: 1.0, tp2: 1.5 },
    // «Лимитом»: a retest of the broken level at most maxAtr·ATR₅ from the entry, dropped after so many 1m candles
    limitEntry: { maxAtr: 0.3, bars: 3 },
    // The plan on the chart: how near its line the pointer has to be to drag it, the opacity of the bands; a plan
    // that does not pay and a cancelled one are grey
    style: {
      stop: "#ef5350", take: "#26a69a", entry: "#d1d4dc", grey: "#8b9098", trigger: "#ffb300",
      band: { stop: 0.16, take: [0.2, 0.13, 0.07] as readonly [number, number, number], grey: 0.07 }, cancelledAlpha: 0.45, grabPx: 5,
      // the card of a plan or of the manual calculator covers so many px at the left of the chart (`left-2 w-88` in terminal.tsx)
      cardPx: 360,
    },
    // The manual position calculator: 5m and 1m candles up to the entry that its takes are looked for in, and the takes in R
    // after costs when there is no leg to take them from
    manual: { bars: { m5: 300, m1: 1500 }, takesR: [1, 2, 3] as readonly [number, number, number],
      // «Одним тейком»: where it stands in R after costs, and for how many 5m candles it is held. On 17 312 Impulses one take
      // gave the same as the parts and as 3R, within the error (.scratch/pump-exits/RESULTS.md)
      single: { takeR: 2, holdBars: 48 } },
    // «Проверка» of a plan (.scratch/signal-quality/spec.md). `ok` / `warn`: the borders of green and yellow.
    // noise: the stop in average 1m candles (the last `candles` before the entry). Of 26 370 random entries on moving days
    // a stop of 1 candle was hit within 15 minutes in 69%, of 1.5 in 56%, of 3 in 27%.
    // costs: their share of the way to the stop; with a take as far as the stop 20% ask for 60% of wins, a third for 67%.
    // margin: isolated liquidation has to lie this much further than the stop, the exchange counts it by the mark price
    // jump: after a 1m candle of `minute` of the price against the trade within the last `candles` of them, 1 stop in `oneIn`
    // was filled `past` or more beyond its price; without one, 1 in about 230 (214 stops of 34 coins, .scratch/stop-cost/RESULTS.md)
    check: {
      noise: { ok: 3, warn: 1.5, candles: 14 },
      costs: { ok: 0.2, warn: 1 / 3 },
      margin: { buffer: 1.2, cacheMin: 720, retrySec: 60, timeoutMs: 8000 },
      jump: { candles: 1440, minute: 0.01, past: 0.01, oneIn: 40 },
    },
    // Percent of the position closed at TP1 / TP2 / TP3
    exitSplit: [50, 30, 20],
    timeStopBars: 6,
    // The plan is over this many 5m candles after the Trigger even when TP1 was taken
    maxPlanBars: 24,
    // On-demand 1m and aggTrade streams: Focus first, then by E; a symbol that has them keeps them until another one's E is
    // keepSlotE points higher, and for keepSec after it left «Истощение» while there is room. Candles that stopped coming
    // for staleSec after the last one's end are loaded over REST. The 1m history is asked for again after retrySec, then twice as long each time.
    // A price of the all-market ticker may be this much older than its arrival (tickerLagSec): a trade from after that is newer
    onDemand: { keepSlotE: 5, keepSec: 60, staleSec: 60, retrySec: 10, retryMaxSec: 300, tickerLagSec: 2 },
    // H23 waits this long for the level of the Trigger (the 1m candles are only just being loaded)
    hintLevelWaitSec: 10,
    // After a restart the Setups of the last hours are taken back from the journal
    restoreLookbackMin: 180,
    maxOnDemandStreams: 20,
  },

  // «Журнал» of the manual plans (.scratch/trade-journal/spec.md)
  trades: {
    // An entry better than the market by more than this share of the price waits as a limit order, for limitHours
    limitFromShare: 0.0005,
    limitHours: 4,
    // No frame of prices for so long: the 1m candles are read before live prices count again. Also the age at which a price is too old to enter at
    gapSec: 10,
    retrySec: 30,
    // How far each trade was seen is written this often: after a crash the candles are read from there
    saveSec: 60,
    maxOpen: 20,
    // Coins of «Монеты в игре» that the same trade is counted on
    peers: 5,
    // All stops at once (.scratch/total-risk/RESULTS.md). ok / warn: the borders of green and yellow as a share of the deposit, a common
    // rule and not tested. btcBeta: from this β on a plan is a bet on BTC. Of 341 678 trades the stop was hit in 58%, in 74% when it was
    // hit for another one of the same side and both had such a β, in 60% when neither had
    openRisk: { ok: 0.06, warn: 0.2, btcBeta: 0.5 },
  },

  risk: {
    usdt: 10,
    // 0 = not set: the plan card then shows no minimal leverage
    depositUsdt: 0,
  },

  fee: FEE,

  liq: {
    // Liquidations of one side within windowSec reach the TurnoverThreshold
    cascade: { minUsdt: 100_000, turnoverMult: 0.5, turnoverAvgMin: 60, windowSec: 60 },
    // Rows of the `liquidations` table live this long (PRD §8)
    retentionDays: 7,
    // Chart markers (PRD §8): small below mediumUsdt, large from largeUsdt on; `size` multiplies the chart library's
    // marker, which is never drawn below 12 px, so a multiplier under 1 would look like 1
    marker: { mediumUsdt: 50_000, largeUsdt: 500_000, size: { small: 1, medium: 1.6, large: 2.5 } },
    // The page asks for the stored liquidations again this long after a failed request
    historyRetrySec: 5,
  },

  rvol: { projectionMinFrac: 0.25 },

  funding: {
    // funding8h = rate × toH / fundingIntervalHours; symbols missing from
    // `fundingInfo` are treated as defaultIntervalH-hour symbols (§2)
    normalize: { toH: 8, defaultIntervalH: 8 },
  },

  tape: {
    // Print threshold: minUsdt / turnoverMult / turnoverAvgMin form a TurnoverThreshold
    minUsdt: 10_000,
    turnoverMult: 0.1,
    turnoverAvgMin: 60,
    mergeMs: 100,
    keep: 200,
    chartThresholdMult: 5,
    // Next to each Wall: what the aggressors filled at its price over the last fillWindowSec (PRD §8)
    fillWindowSec: 60,
    // The tape list and the chart circles are redrawn at most this often: BTC prints several times a second
    redrawMs: 250,
    // Circles on the chart (PRD §8 «радиус по сумме»): radius = minPx · √(usdt / chart threshold), capped at maxPx
    bubble: { minPx: 4, maxPx: 18, labelMinPx: 9 },
  },

  // Header context strip (PRD §4 «Полоса контекста»): price and 5m / 1h change, the first symbol opens on click
  context: {
    symbols: ["BTCUSDT", "ETHUSDT"],
    // The 1h change is measured against the open of the 1m candle 60 minutes back, reloaded once a minute
    hourRefreshSec: 60,
  },

  // Price Alerts (§13.4)
  alerts: {
    maxLatencyMs: 1500,
    // A repeating alert fires at most once in this long
    repeatMin: 5,
    maxActive: 100,
    // Alerts that are over (fired once, switched off) stay in the table this long
    retentionDays: 30,
    // A page that was closed shows what fired in the last hours when it opens
    missedHours: 24,
    // The table is read or written again this long after a failure; the last closed candle of a close alert too, then
    // twice as long each time, up to `retryMaxSec`
    retrySec: 10,
    retryMaxSec: 300,
    // The server's last price tells which side a new alert starts on only while it is this fresh
    priceFreshSec: 2,
    // The exchange's price frames can come seconds late (5.6 s seen live), and a price from before the alert must not fire
    // it. One more than this old is not late: the clocks disagree (a recording is played, or ours is far off)
    priceLateMaxSec: 60,
    // The page's report that it saw a crossing first: tried for a minute, longer than a restart of the server
    report: { attempts: 12, retrySec: 5 },
    // «Не сохранено» over the chart
    errorSec: 10,
    // `grabPx`: how near its line the pointer has to be to drag it or open its menu
    style: { color: "#ff8fd0", grabPx: 5 },
    // «Алерт» beside a level of the chart: how near its line the pointer has to be, how long it rests there before the
    // button comes up, and how long the button (a Wall's tooltip too) waits for a pointer that has left the level
    levelButton: { reachPx: 5, dwellMs: 150, graceMs: 250 },
  },

  hints: {
    evalThrottleMs: 1000,
    // H16: how often the page looks whether its data has just gone stale
    staleCheckMs: 250,
    maxVisible: 3,
    // No `critical` entry on purpose: a critical hint stays until clicked or until its
    // condition clears (§11)
    autoHideSec: { info: 15, warning: 30 } satisfies Partial<Record<Severity, number>>,
    // Hysteresis (§11.2, 10–20%): a condition that holds is let go only this far below its threshold
    hysteresisFrac: 0.15,
    // H24 and H25 of a plan marked «не окупает издержки» are shown without a sound; true: they sound like the others
    soundUnpaidPlans: false,
    // H16: a book that lost its sync gets this long to come back (a normal resync takes well under a second)
    bookDesyncSec: 2,
    // Server rules (§11.3). H09 / H10: price and OI over the same `bybit.oiChangeMin` minutes, both magnitudes in %
    oiMove: { pricePct: 0.5, oiRisePct: 2, oiFallPct: 1.5 },
    // The price side of H09, H10 and H20 needs live prices: none for this long is a gap, and what follows it waits a whole window
    priceGapSec: 30,
    // Rows of the `hints` table live this long
    retentionDays: 90,
    // H14: funding per 8 h in % (negative funding = the crowd is short), or accounts long / short
    crowd: { fundingLongPct: 0.05, fundingShortPct: 0.03, longShortRatio: 2.5 },
    // H20: the benchmark's 5m change in %, for symbols with β above minBeta
    btcMove: { pct: 1, minBeta: 1 },
    // H06: a Wall this close to the price, %. H07: at least this part of a Wall gone within so many seconds, and no trade
    // at its level since tradeSlackMs before it was last whole (the two exchanges' clocks and books are not in step)
    // Only Walls within pulledNearPct of the price; one that turns up within movePct (at least the next bin) was moved, not
    // pulled; frames more than maxGapMs apart (book time) start the watch over
    wall: { nearPct: 0.3, pulledFrac: 0.7, pulledSec: 3, tradeSlackMs: 500, pulledNearPct: 0.5, movePct: 0.05, maxGapMs: 1000 },
    // H13: |imbalance| of the ±bandPct band (one of `book.imbalance.bandsPct`) for longer than holdSec
    imbalance: { bandPct: 0.5, min: 0.4, holdSec: 10 },
    // H19: spread above mult × its median over medianMin minutes, one sample a second; silent until minSamples of them.
    // Where the median is a tick or two, 3 medians are passed all the time: so at least minTicks wide, holdSec seconds in a row.
    // Without a quote for more than maxSilentSec the spread is not known to hold any more
    spread: { mult: 3, medianMin: 60, minSamples: 300, minTicks: 5, holdSec: 5, maxSilentSec: 10 },
    // H15 / H22 speak of a candle that has just closed: only this long after its close
    closeFreshSec: 60,
    // H22: so many closes before the sweep on the inner side of the level
    sweep: { insideBars: 6 },
    // H12: projected volume of the candle against the SMA of the smaPeriod candles before it, from this part of the candle
    // on: on 7 days of 10 coins, half of the candles named from a quarter on closed below ×3
    volume: { mult: 3, smaPeriod: 20, fromFrac: 0.5 },
    // H15: the newest closed candle against the rest of the last `bars`
    divergence: { bars: 20 },
    // H17: ER below this and CHOP above `rating.chopThreshold`, over the rating's own windows
    chop: { maxEr: 0.2 },
    // H18: the funding charge is closer than this
    funding: { soonMin: 3 },
    // H21 / H22: HTF Zones of this Zone Strength and more. One already spoken of may lose a point: the Fib zone, a
    // confluence, moves with every candle. H21: the price inside or this close, %; it speaks of a zone again only when the
    // price has been leftPct away from it in between, or leftWidthFrac of its width if that is more: a volatile coin has wide
    // zones, and there 0.5% is less than one candle
    zone: { minStrength: 6, keepStrength: 5, nearPct: 0.2, leftPct: 0.5, leftWidthFrac: 0.1 },
    // H26: distance from the session VWAP in σ. Right after 00:00 UTC σ is made of a few minutes and means nothing
    vwap: { sigmas: 2.5, minSessionMin: 30 },
    // H30 speaks once of a line: its state is per line, and a broken one is shown for 48 h. H31 / H32: once a sweep
    // H18: its state is per charge, so the cooldown only has to outlast the three minutes before it
    cooldownMin: { H06: 5, H07: 3, H09: 15, H10: 15, H11: 3, H13: 2, H14: 60, H17: 30, H18: 3, H19: 5, H20: 5, H21: 15, H22: 30, H26: 30, H29: 10, H30: 2880, H31: 1440, H32: 1440 },
    // Cooldowns in candles of the chart's timeframe. H08: the grid moves with every candle, and one candle gave 81 a day on 5m
    cooldownBars: { H08: 6, H12: 1, H15: 3 },
    // A reload of the page does not forget what its rules said in the last hours
    rememberHours: 24,
    // The bell keeps this many hints of the session
    historyMax: 200,
    // Hints of symbols that are not on the chart, kept per symbol for when the trader opens it
    keepPerSymbol: 20,
    // The browser's own hints wait for the server (offline) and are sent again this often, at most this many
    saveRetrySec: 5,
    saveQueueMax: 500,
    saveBatchMax: 100,
  },

  backtest: {
    kTp: 1,
    kSl: 1,
    horizonBars: 12,
    grid: {
      kTp: [1, 1.5, 2],
      kSl: [0.75, 1],
      horizonBars: [6, 12, 24],
    },
    feeBps: {
      takerTaker: { entry: FEE.takerBps, exit: FEE.takerBps },
      makerEntry: { entry: FEE.makerBps, exit: FEE.takerBps },
    },
    // slippage = spreadMult × spread + plusBps; defaultBps when there is no spread history
    slippageBps: { spreadMult: 0.5, plusBps: 1, defaultBps: 3 },
    walkForward: { trainDays: 30, testDays: 7 },
    // The search over the SR weights moves this many points at a time; an average R that falls by more than `maxGap` from
    // the training to the test is told as overfitting (PRD §12.4)
    calibration: { step: 5, maxGap: 0.3 },
    // «топ-50 по объёму» (PRD §12.5)
    topSymbols: 50,
    // Trades the page loads at once: about 50 MB of JSON; a run of 50 coins may have millions
    shownTrades: 200_000,
    // Runs in the list of the page (PRD §12.5)
    listedRuns: 20,
    // «На истории» beside the Signals: asked for again this long after a failure
    historyRetrySec: 30,
    // What one run may ask for
    // planCoinDays: coins × days of a run of Reversal Setups, whose baseline takes 23 KB for each (460 MB at the limit)
    limits: { symbols: 100, days: 400, horizonBars: 288, topN: 10, planCoinDays: 20_000 },
    // History loaded before the period: the 200 closed 15m candles of the warm-up (50 h), and long enough to tell that a
    // coin was listed for the Universe's 3 days
    leadDays: 3,
    // Signals by which a trade is opened: the states of a Breakout a trader may act on
    breakoutStates: ["preparing", "breaking", "confirmed"] as readonly BreakoutState[],
    // `ratingTop`: at every 5m close the first topN coins by SR are an event each (PRD §12.4: the top 5)
    topN: 5,
    // Maker entry: the limit order waits this many 1m candles (PRD §12.3)
    makerFillBars: 3,
    // Trades fewer than this in a cell of the report say nothing yet (PRD §12.4)
    minEvents: 200,
    // The error of an average needs at least so many days: the trades of one day are not independent of each other
    minErrorDays: 5,
    // History from data.binance.vision (PRD §12.1)
    archive: {
      cacheDir: "data/archive",
      concurrency: 8,
      timeoutSec: 60,
      // Pause after a failed download, doubled with every further attempt
      attempts: 4,
      retrySec: 1,
      // A file with a wrong checksum is downloaded once more, then rejected
      checksumAttempts: 2,
      // This many days of one finished month missing from the cache are taken from the monthly file instead
      monthlyMinDays: 15,
      // A day's file appears 6–11 hours after its end, sometimes two weeks later (2026-10-28). Days this young that are
      // not there yet come over REST, today included
      restDays: 30,
      // Share of Binance's weight limit the REST days may spend per minute: the screener runs next to a backtest
      restPaceFrac: 0.2,
      // The forming candle is told from a closed one by our clock, which may be off by this much
      clockMarginSec: 10,
    },
  },

  notify: {
    // volume 0..1 of the signal sounds (PRD §13.1); the trader changes it in the gear panel
    browser: { minSr: 70, volume: 0.6 },
    telegram: {
      minSr: 75,
      minSeverity: "critical" as Severity,
      // H01 / H02 with at least this Breakout Strength are «высокая вероятность пробоя» and pass the two filters above
      likelyBreakoutMinStrength: 60,
      rate: { minIntervalMs: 3000, maxPerMin: 20 },
      // Above this many waiting messages the oldest of the lowest severity is dropped
      queueMax: 100,
      // A message that waited this long says so; after staleMin it is not sent at all, unless it is a Price Alert
      lateFromMin: 2,
      staleMin: 10,
      // «Рекомендую войти» says «now»: it is dropped sooner
      adviceStaleMin: 3,
      timeoutSec: 10,
      // Pause after a network or server error, doubled with every further one
      retry: { firstSec: 5, maxSec: 60 },
      // «Тест» answers at once instead of waiting out a longer pause
      testMaxWaitSec: 10,
    },
  },

  ws: {
    staleSec: 5,
    reconnectBackoffMs: { initial: 1000, factor: 2, max: 30_000, jitterFrac: 0.2 },
    // PRD §15 «Надёжность» and §2: no message for watchdogSec → the connection is dead
    watchdogSec: 20,
    // Data that comes this much later than the exchange sent it is late: a connection slower than its data queues it up at the
    // exchange, and every message is later than the one before. Late for holdSec in a row → a new connection, which starts
    // without the queue; at most one in retrySec, because on a network that stays this slow it does not help for long
    // confirmSec: how long the clocks may take to be compared again first, because a wrong clock looks the same.
    // The page is told from maxSec on, until the data is younger than clearSec
    lag: { maxSec: 5, clearSec: 3, holdSec: 5, retrySec: 60, confirmSec: 3 },
    // Probe a quiet connection after this long, so a calm stream is not mistaken for a dead one
    idleProbeSec: 10,
    // Binance Futures allows 10 incoming messages per second per connection
    maxMessagesPerSec: 10,
    // Streams per SUBSCRIBE/UNSUBSCRIBE message
    subscribeChunk: 100,
    // Binance drops a connection after 24 h; reconnect on purpose before that
    plannedReconnectH: 23,
    // Consecutive failed attempts after which the connection counts as down (red indicator)
    downAfterAttempts: 5,
    // Candles reloaded after a reconnect to close the gap (PRD §5 step 6)
    resyncCandles: 50,
  },

  levels: {
    htf: "1d" as Settings["htfLevels"],
    // §5 «Данные»: REST history of the higher timeframe (4h ≈ 83 days, 1d a year, 1w two years)
    historyBars: { "4h": 500, "1d": 365, "1w": 104 } satisfies Record<HtfTF, number>,
    // §5 Layer 1: ATR(14) of the higher timeframe, POC bins of 0.1·ATR
    atrPeriod: 14,
    pocBinAtr: 0.1,
    // `PC` (close of the previous period) is off by default (§5 table)
    showPc: false,
    style: {
      // period levels grey, POC purple (§5 «Отрисовка»); a touched POC fades to `pocTouchedAlpha`
      period: "#9aa0a6",
      poc: "#b388ff",
      pocTouchedAlpha: 0.3,
      // the Fib labels move left by this much while the levels are shown, so the two never overlap (§5 «Отрисовка»)
      labelColumnPx: 96,
    },
    pivotK: { "4h": 5, "1d": 3, "1w": 2 } satisfies Record<HtfTF, number>,
    mergeAtr: 0.5,
    maxPerSide: 3,
    rangeAtr: 3,
    zoneWidthAtr: { min: 0.3, max: 1 },
    reaction: { minAtr: 1, withinBars: 5 },
    minZoneStrength: 3,
    // §5 Layer 2 step 5: «последняя реакция в пределах 20 свечей», tests beyond 3 weaken the zone
    recentReactionBars: 20,
    freeTests: 3,
    // §5 Layer 2 step 6: a broken zone stays until the close is farther than 3·ATR from it or 30 candles pass untouched
    brokenExpiry: { atr: 3, bars: 30 },
    // round numbers for the confluence: multiples of 5·10^(digits − 2) of the price (97 000 → 5 000, 180 → 50, 2.3 → 0.5)
    roundStepMult: 5,
    zoneStyle: {
      // §5 «Отрисовка»: resistance red, support green; the fill opacity grows with S from 10% (S 3) to 35% (S 10)
      resistance: "#ff5252",
      support: "#26a69a",
      alpha: { min: 0.1, max: 0.35 },
    },
    // 4h Sloping Lines (§5 «Наклонные»), by the rules they were tested with: distances in ATR(14) of 4h, spans in 4h candles.
    // Pivots of the last lookBars; a touch within touchAtr; whole while no close is crossAtr beyond; broken by a close
    // breakAtr beyond, and then shown for brokenBars (48 h) or until a close failAtr back. A return: leaveAtr away, then nearAtr
    sloping: {
      historyBars: 120, atrPeriod: 14, pivotK: 2, lookBars: 90, minSpanBars: 6, minTouches: 3, touchAtr: 0.25, touchGapBars: 3,
      slopeAtr: 1, crossAtr: 0.1, breakAtr: 0.15, brokenBars: 12, failAtr: 0.4, leaveAtr: 0.35, nearAtr: 0.15,
      // whole lines an edge, nearest to the price; two closer than sameAtr there are one
      maxPerEdge: 2, sameAtr: 0.5,
      style: { color: "#c0ca33", grabPx: 5 },
    },
    // «Структура» (§5), by the rules it was tested with (`.scratch/signal-quality/spec.md`, item 6). Spans in candles of the
    // timeframe they speak of. Equal highs / lows: 15m pivots within tolAtr of each other, gapBars apart, not older than
    // lookBars; a sweep is told of for sweepBars, and a BOS counts as its answer that long. An Order Block is looked for up to
    // backBars before the extreme and lives blockBars. The range of discount / premium is rangeBars of 1h
    structure: {
      historyBars: { "15m": 300, "1h": 400, "4h": 200, "1d": 200 },
      pivotK: 2, tolAtr: 0.25, gapBars: 3, lookBars: 96, sweepBars: 16, backBars: 6, blockBars: 240, rangeBars: 72,
      maxPerEdge: 2, maxBreaks: 3,
      style: { equal: "#4dd0e1", up: "#26a69a", down: "#ef5350", block: "#5c9dff", blockAlpha: 0.12, grabPx: 5 },
    },
    // §5 «Связь с подсказками и сигналами», breakout part: zones of this timeframe feed the Breakout Strength (the
    // screener runs for the whole Universe and does not follow the chart's switch)
    breakout: {
      htf: "1d" as HtfTF,
      // the breakout level coincides with a zone when it is within 0.5·ATR15 of it; a strong zone (S ≥ 6) whose near
      // edge is within obstacleAtr15·ATR15 beyond the level stands «сразу за уровнем»
      coincideAtr15: 0.5,
      obstacleAtr15: 1,
      strongZone: 6,
      points: 5,
      // the daily candles are loaded again this long after the UTC day opens (the closing kline is final by then)
      reloadDelaySec: 60,
      // a failed load of those candles is tried again after this pause; meanwhile the strength goes without zones
      retrySec: 300,
    },
  },

  vwap: {
    // Band offsets in σ: ±1σ, ±2σ, ±2.5σ
    bands: [1, 2, 2.5] as readonly [number, number, number],
    // §5: sums always over 1m candles, loaded back to the anchor but at most this many (1500 = 25 h, one klines request)
    oneMinuteBars: 1500,
    // Manual anchors (Alt+Shift+click) kept in settings, one per symbol; the oldest is dropped beyond this
    maxAnchors: 50,
    style: {
      session: "#4da3ff",
      anchored: "#c77dff",
      // opacity of the ±1σ, ±2σ, ±2.5σ band lines
      bandOpacity: [0.55, 0.4, 0.3] as readonly [number, number, number],
    },
  },

  // Fixture recording and replay (PRD §0 step 3, T05)
  fixtures: {
    recordMinutes: 30,
    // Replay speed range ×1…×20, and the speed when none is chosen
    minSpeed: 1,
    maxSpeed: 20,
    defaultSpeed: 1,
    // Pause before the recorder reopens a dropped socket
    socketReopenMs: 1000,
  },
} as const;
