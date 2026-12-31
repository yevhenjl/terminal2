import { z } from "zod";
import type { BreakoutState, RatingRow, Side } from "@/lib/types";
import type { ComponentKey, PenaltyCode } from "./score";

/**
 * One row of «Топ для скальпа» (PRD §10.6 step 5) as the server sends it. Follows `RatingRow` of Appendix A, with
 * what the browser needs on top: the rank, the signal badge, the points behind the hover breakdown, and features
 * that may be unknown (null) — a missing component is left out of `components`, not sent as 0.
 */
export interface ScalpRatingRow {
  rank: number;
  symbol: string;
  /** SR after the EMA smoothing, 0…100; the order is built on it. */
  sr: number;
  /** SR of this recalculation before smoothing. */
  srRaw: number;
  side: Side;
  /** Since when it is rated for this side, ms, and how often the side changed in the last hours; null from an older server. */
  sideSince: number | null;
  sideFlips: number;
  dSource: RatingRow["dSource"];
  /** The Signal behind d and s_setup (the row's badge); null when d comes from elsewhere. */
  signal: { kind: "breakout15m" | "impulse5m"; state?: Exclude<BreakoutState, "failed">; strength?: number } | null;
  components: Partial<Record<ComponentKey, number>>;
  /** Renormalised weight × component: what each known component adds to SR. */
  points: Partial<Record<ComponentKey, number>>;
  penalties: { code: PenaltyCode; points: number }[];
  features: RatingFeaturesWire;
  /** Up to three «почему» chips: the components that add the most. */
  reasons: string[];
  /** Mean R after costs of the row's SR decile in the calibration, and the share of takes; null without one. */
  expectancyR: number | null;
  hitRate: number | null;
  calibrated: boolean;
}

/** `RatingFeatures` of Appendix A with null for unknown values, plus the inputs of s_flow and the RVOL source. */
export interface RatingFeaturesWire {
  er12: number | null;
  costRatio: number | null;
  natr5: number | null;
  rvolTod1h: number | null;
  /** `tod` = RVOLᵗᵒᵈ₁ₕ; `24h` = RVOL₁ₕ against QV₂₄ / 24 while the time-of-day profile is not loaded. */
  rvolSource: "tod" | "24h" | null;
  beta: number | null;
  rs: number | null;
  chop: number | null;
  spreadBps: number | null;
  quoteVol24h: number;
  oiChg15m: number | null;
  oiChg1h: number | null;
  cvd1h: number | null;
  funding8h: number | null;
  hourReturnPct: number | null;
}

/** SSE `rating`, every recalculation (5 s): the first `rating.showTop` rows in order, and the warm-up. */
export interface RatingEvent {
  ts: number;
  rows: ScalpRatingRow[];
  /**
   * Smoothed SR of every rated symbol, not only the first `showTop`, with the side d it was scored for: the Breakout
   * tabs sort by it and the Impulse tab shows it (PRD §10.2, §10.3), each only where the side is the row's. A symbol
   * with no entry has no SR (warming up or excluded at step 1).
   */
  scores: Record<string, { sr: number; side: Side }>;
  /** β to BTC over 24 h (288 5m candles) of every warm Universe symbol, for the context strip (PRD §4). */
  betas: Record<string, number>;
  /** Universe symbols with their 5m history vs all of them; the rest have no SR yet («прогрев»). */
  warmup: { ready: number; total: number };
  /** True while SR is made as in the calibration the trader applied; else the header says «не откалиброван». */
  calibrated: boolean;
  /**
   * Feeds with no data for any rated symbol: `spread` (`!bookTicker`: no spread filter, no s_cost), `funding`
   * (`!markPrice@arr@1s` / `fundingInfo`: no funding penalties). Shown above the table.
   */
  gaps: ("spread" | "funding")[];
}

const num = z.number().nullable();
const comp = z.object({
  eff: z.number(), cost: z.number(), act: z.number(), setup: z.number(),
  liq: z.number(), vol: z.number(), flow: z.number(), ind: z.number(),
}).partial();

export const scalpRatingRow = z.object({
  rank: z.number(),
  symbol: z.string(),
  sr: z.number(),
  srRaw: z.number(),
  side: z.enum(["long", "short"]),
  sideSince: num.default(null),
  sideFlips: z.number().default(0),
  dSource: z.enum(["signal", "reversalSetup", "hourReturn"]),
  signal: z.object({
    kind: z.enum(["breakout15m", "impulse5m"]),
    state: z.enum(["preparing", "breaking", "confirmed"]).optional(),
    strength: z.number().optional(),
  }).nullable(),
  components: comp,
  points: comp,
  penalties: z.array(z.object({ code: z.enum(["overheat", "crowdedFunding", "fundingSoon", "chop"]), points: z.number() })),
  features: z.object({
    er12: num, costRatio: num, natr5: num, rvolTod1h: num, rvolSource: z.enum(["tod", "24h"]).nullable(),
    beta: num, rs: num, chop: num, spreadBps: num, quoteVol24h: z.number(), oiChg15m: num, oiChg1h: num,
    cvd1h: num, funding8h: num, hourReturnPct: num,
  }),
  reasons: z.array(z.string()),
  expectancyR: num,
  hitRate: num.default(null), // a server from before ticket 44 does not send it
  calibrated: z.boolean(),
});

export const ratingEvent = z.object({
  ts: z.number(),
  rows: z.array(scalpRatingRow),
  // a server from before ticket 28 sends neither
  scores: z.record(z.string(), z.object({ sr: z.number(), side: z.enum(["long", "short"]) })).default({}),
  betas: z.record(z.string(), z.number()).default({}),
  warmup: z.object({ ready: z.number(), total: z.number() }),
  calibrated: z.boolean(),
  // a server from before the T27 review sends no gaps
  gaps: z.array(z.enum(["spread", "funding"])).default([]),
});
