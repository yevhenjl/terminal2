import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import { symbolSchema } from "@/lib/exchange/symbol";
import type { Settings } from "@/lib/types";

const tf = z.enum(["1m", "5m", "15m", "1h"]);
const severity = z.enum(["info", "warning", "critical"]);
const finite = z.number().finite();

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
  hints: z.record(z.string(), z.object({ enabled: z.boolean(), sound: z.boolean(), minSeverity: severity })),
  srWeights: z.object({
    eff: finite.min(0), cost: finite.min(0), act: finite.min(0), setup: finite.min(0),
    liq: finite.min(0), vol: finite.min(0), flow: finite.min(0), ind: finite.min(0),
  }).refine((w) => Object.values(w).some((x) => x > 0), "at least one weight must be above 0"),
  notify: z.object({
    browser: z.boolean(), telegram: z.boolean(), minSr: finite.min(0).max(100), favoritesOnly: z.boolean(),
    sound: z.boolean(), volume: finite.min(0).max(1),
  }),
  layout: z.enum(["1x1", "2x2"]),
  htfLevels: z.enum(["off", "4h", "1d", "1w"]),
  vwap: z.object({
    session: z.boolean(), bands: z.boolean(),
    anchors: z.array(z.object({ symbol: z.string(), t: finite })).max(DEFAULTS.vwap.maxAnchors),
  }),
  riskUsdt: finite.positive(),
  bookSource: z.enum(["bybit", "binance", "sum"]),
  rpi: z.boolean(),
  bookShow: z.boolean(),
  bookScale: z.enum(["linear", "sqrt", "log"]),
  heatmap: z.object({ "1m": z.boolean(), "5m": z.boolean(), "15m": z.boolean(), "1h": z.boolean() }),
  directionMode: z.enum(["momentum", "meanReversion", "auto"]),
  reversalPlan: z.boolean(),
  impulseMode: z.enum(["move", "volatility"]),
  cvdAnchor: z.enum(["firstVisible", "utcDay"]),
} satisfies { [K in keyof Settings]: z.ZodType<Settings[K]> };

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
    hints: {}, // per-rule entries appear with the hint rules; a rule without one uses its own default
    srWeights: { ...DEFAULTS.rating.weights },
    notify: {
      browser: true, telegram: false, minSr: DEFAULTS.notify.browser.minSr, favoritesOnly: false,
      sound: true, volume: DEFAULTS.notify.browser.volume,
    },
    layout: "1x1",
    htfLevels: DEFAULTS.levels.htf,
    vwap: { session: false, bands: true, anchors: [] }, // bands only show with the lines (`V`), so on by default
    riskUsdt: DEFAULTS.risk.usdt,
    bookSource: DEFAULTS.book.source,
    rpi: false,
    bookShow: true, // PRD §6: the strip is part of the main chart; `B` hides it
    bookScale: DEFAULTS.book.strip.scale,
    heatmap: { ...DEFAULTS.book.heatmap.tfs }, // PRD §6: on by default for 5m; `T` switches it for the shown timeframe
    directionMode: DEFAULTS.rating.directionMode,
    reversalPlan: false,
    impulseMode: DEFAULTS.screener.impulse.mode,
    cvdAnchor: DEFAULTS.chart.cvdAnchor,
  };
}

export const SETTINGS_KEYS = Object.keys(settingsSchema) as (keyof Settings)[];
