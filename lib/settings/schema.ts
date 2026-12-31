import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import { TIMEFRAMES } from "@/lib/chart/timeframes";
import { symbolSchema } from "@/lib/exchange/symbol";
import type { Settings } from "@/lib/types";

const tf = z.enum(TIMEFRAMES);
const severity = z.enum(["info", "warning", "critical"]);
const finite = z.number().finite();
const points = finite.min(0).max(100); // SR points a penalty takes off

/** The NATR₅ trapezoid (PRD §10.6): up from `zeroBelowPct` to `fullFromPct`, 1 to `fullToPct`, down to `zeroAbovePct`. */
export function natrInOrder(t: Settings["srThresholds"]["natr5"]): boolean {
  return t.zeroBelowPct < t.fullFromPct && t.fullFromPct <= t.fullToPct && t.fullToPct < t.zeroAbovePct;
}

const directionMode = z.enum(["momentum", "meanReversion", "auto"]);
const impulseMode = z.enum(["move", "volatility"]);
const srWeights = z.object({
  eff: finite.min(0), cost: finite.min(0), act: finite.min(0), setup: finite.min(0),
  liq: finite.min(0), vol: finite.min(0), flow: finite.min(0), ind: finite.min(0),
}).refine((w) => Object.values(w).some((x) => x > 0), "at least one weight must be above 0");
/** Weights of the Exhaustion Score E (PRD §10.7), scaled to 100 where they are used. */
export const reversalWeights = z.object({
  vwap: finite.min(0), ema: finite.min(0), climax: finite.min(0), flow: finite.min(0), oiFunding: finite.min(0),
  liq: finite.min(0), level: finite.min(0), candle: finite.min(0), btc: finite.min(0),
}).refine((w) => Object.values(w).some((x) => x > 0), "at least one weight must be above 0");
const srThresholds = z.object({
  // the rating covers the screener's Universe: a lower floor would let nothing more in
  minQuoteVol24h: finite.min(DEFAULTS.screener.universe.minQuoteVol24h),
  maxSpreadBps: finite.positive(),
  natr5: z.object({ zeroBelowPct: finite.min(0), fullFromPct: finite, fullToPct: finite, zeroAbovePct: finite })
    .refine(natrInOrder, "NATR thresholds must grow from left to right"),
  overheatAtr: finite.positive(), crowdedFunding8hPct: finite.positive(), fundingSoonMin: finite.min(0),
  chopThreshold: finite.min(0).max(100),
  penalties: z.object({ overheat: points, crowdedFunding: points, fundingSoon: points, chop: points }),
});

// One schema per top-level key: the API replaces a key as a whole, and a stored value that stops
// fitting its schema (an older version of the app wrote it) falls back to that key's default alone.
// `satisfies` keeps this in step with the App. A `Settings` type.
export const settingsSchema = {
  defaultTf: tf,
  lastSymbol: symbolSchema,
  favorites: z.array(symbolSchema).refine((list) => new Set(list).size === list.length, "a symbol is listed twice"),
  fibOrientation: z.enum(["extension", "retracement"]),
  fibAnchor: z.enum(["candle", "swingLeg"]),
  fibShow: z.boolean(),
  fibForming: z.boolean(),
  fibLevels: z.array(finite).refine((list) => new Set(list).size === list.length, "a level is listed twice"),
  impulsePullback: z.boolean(),
  exitMode: z.enum(["split", "single"]),
  hints: z.record(z.string(), z.object({ enabled: z.boolean(), sound: z.boolean(), minSeverity: severity })),
  srWeights,
  srThresholds,
  takerFeeBps: finite.min(0).max(100),
  notify: z.object({
    browser: z.boolean(), minSr: finite.min(0).max(100), favoritesOnly: z.boolean(),
    sound: z.boolean(), volume: finite.min(0).max(1),
  }),
  telegram: z.object({
    enabled: z.boolean(), minSeverity: severity, minSr: finite.min(0).max(100), favoritesOnly: z.boolean(),
    // added later: without a default a `telegram` stored before them would not fit, and the trader's choices would be lost
    likelyBreakout: z.boolean().default(true), levelRetest: z.boolean().default(true), slopingRetest: z.boolean().default(true),
    entryAdvice: z.boolean().default(false), wakingStrong: z.boolean().default(false), waking: z.boolean().default(false),
    btcFall: z.boolean().default(false),
  }),
  layout: z.enum(["1x1", "2x2"]),
  htfLevels: z.enum(["off", "4h", "1d", "1w"]),
  slopingLines: z.boolean(),
  structureLayer: z.boolean(),
  vwap: z.object({
    session: z.boolean(), bands: z.boolean(),
    anchors: z.array(z.object({ symbol: z.string(), t: finite })).max(DEFAULTS.vwap.maxAnchors),
  }),
  riskUsdt: finite.positive(),
  depositUsdt: finite.min(0),
  bookSource: z.enum(["bybit", "binance", "sum"]),
  rpi: z.boolean(),
  bookShow: z.boolean(),
  bookScale: z.enum(["linear", "sqrt", "log"]),
  // 4h was added later: without a default a `heatmap` stored before it would not fit, and the trader's choices would be lost
  heatmap: z.object({ "1m": z.boolean(), "5m": z.boolean(), "15m": z.boolean(), "1h": z.boolean(), "4h": z.boolean().default(false) }),
  srCalibration: z.object({
    runId: z.string(), weights: srWeights, thresholds: srThresholds, directionMode, feeBps: finite.min(0), impulseMode,
    deciles: z.array(z.object({
      decile: z.number().int().min(1).max(10), n: z.number().int().min(0), hitRate: finite, expectancyR: finite, from: finite, to: finite,
    })).min(1),
  }).nullable(),
  reversalWeights: z.object({ runId: z.string(), weights: reversalWeights, trainedFrom: finite, trainedTo: finite }).nullable(),
  directionMode,
  reversalPlan: z.boolean(),
  impulseMode,
  cvdAnchor: z.enum(["firstVisible", "utcDay"]),
} satisfies { [K in keyof Settings]: z.ZodType<Settings[K]> };

/** App. B thresholds of the Scalp Rating (PRD §10.6 steps 1, 3 and 4). */
export function defaultSrThresholds(): Settings["srThresholds"] {
  const { minQuoteVol24h, maxSpreadBps, natr5, overheatAtr, crowdedFunding8hPct, fundingSoonMin, chopThreshold, penalties } = DEFAULTS.rating;
  return {
    minQuoteVol24h, maxSpreadBps, natr5: { ...natr5 }, overheatAtr, crowdedFunding8hPct, fundingSoonMin, chopThreshold,
    penalties: { ...penalties },
  };
}

/** App. B defaults of the whole `Settings` object; user overrides are layered on top by `SettingsStore`. */
export function defaultSettings(): Settings {
  return {
    defaultTf: DEFAULTS.chart.defaultTf,
    lastSymbol: DEFAULTS.chart.defaultSymbol,
    favorites: [],
    fibOrientation: "extension", // PRD §7: «Продолжение» by default
    fibAnchor: "candle",
    fibShow: true,
    fibForming: false, // PRD §7: the last closed candle; the forming one makes the levels jump on every tick
    fibLevels: [...DEFAULTS.fib.levels],
    impulsePullback: false, // its levels showed no edge on history: the trader asks for them
    exitMode: "split",
    hints: {}, // per-rule entries appear with the hint rules; a rule without one uses its own default
    srWeights: { ...DEFAULTS.rating.weights },
    srThresholds: defaultSrThresholds(),
    takerFeeBps: DEFAULTS.fee.takerBps,
    notify: {
      browser: true, minSr: DEFAULTS.notify.browser.minSr, favoritesOnly: false,
      sound: true, volume: DEFAULTS.notify.browser.volume,
    },
    // on: the token and the chat in the environment are the switch (PRD §13.2)
    telegram: {
      enabled: true, minSeverity: DEFAULTS.notify.telegram.minSeverity, minSr: DEFAULTS.notify.telegram.minSr, favoritesOnly: false,
      likelyBreakout: true, levelRetest: true, slopingRetest: true,
      btcFall: false, // no proven edge once 2025 was looked at, and the worst case took half of the price
      entryAdvice: false, // such plans showed no profit in the backtest: the trader asks for them
      wakingStrong: false, waking: false, // about 12 and 17 messages a day, and no word of a side: the trader asks for them
    },
    layout: "1x1",
    htfLevels: DEFAULTS.levels.htf,
    slopingLines: false, // they showed no edge on history: the trader asks for them
    structureLayer: false, // the same
    vwap: { session: false, bands: true, anchors: [] }, // bands only show with the lines (`V`), so on by default
    riskUsdt: DEFAULTS.risk.usdt,
    depositUsdt: DEFAULTS.risk.depositUsdt,
    bookSource: DEFAULTS.book.source,
    rpi: false,
    bookShow: true, // PRD §6: the strip is part of the main chart; `B` hides it
    bookScale: DEFAULTS.book.strip.scale,
    heatmap: { ...DEFAULTS.book.heatmap.tfs }, // PRD §6: on by default for 5m; `T` switches it for the shown timeframe
    srCalibration: null,
    reversalWeights: null,
    directionMode: DEFAULTS.rating.directionMode,
    reversalPlan: true, // PRD §1: the verdict and the plan at a glance; `X` hides the plan
    impulseMode: DEFAULTS.screener.impulse.mode,
    cvdAnchor: DEFAULTS.chart.cvdAnchor,
  };
}

export const SETTINGS_KEYS = Object.keys(settingsSchema) as (keyof Settings)[];
