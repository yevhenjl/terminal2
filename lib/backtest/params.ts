import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import { symbolSchema } from "@/lib/exchange/symbol";
import { defaultSrThresholds, reversalWeights, settingsSchema } from "@/lib/settings/schema";
import type { BacktestParams } from "@/lib/types";

const CFG = DEFAULTS.backtest;
const DAY_MS = 86_400_000;
export const BAR_MS = 5 * 60_000;

const bps = z.number().min(0).max(100);
const barrier = z.number().positive().max(10);
const coinsOf = ({ symbols }: Pick<BacktestParams, "symbols">) => (symbols === "top50" ? 50 : symbols.length);
const floorToBar = (t: number) => Math.floor(t / BAR_MS) * BAR_MS;

/**
 * Body of `POST /api/backtest` (PRD §12.5); only the symbols and the period are required. The period is cut to whole 5m
 * candles, so that a run may be repeated.
 */
export const backtestRequest = z.object({
  symbols: z.union([z.literal("top50"), z.array(symbolSchema).min(1).max(CFG.limits.symbols)]),
  from: z.number().int().positive(),
  to: z.number().int().positive(),
  events: z.array(z.enum(["breakout15m", "impulse5m", "hint", "ratingTop", "reversal"])).min(1).default(["breakout15m", "impulse5m"]),
  kTp: barrier.default(CFG.kTp),
  kSl: barrier.default(CFG.kSl),
  horizonBars: z.number().int().min(1).max(CFG.limits.horizonBars).default(CFG.horizonBars),
  feeBps: bps.default(CFG.feeBps.takerTaker.entry),
  makerFeeBps: bps.default(CFG.feeBps.makerEntry.entry),
  slippageBps: bps.default(CFG.slippageBps.defaultBps),
  topN: z.number().int().min(1).max(CFG.limits.topN).default(CFG.topN),
  rating: z.object({ weights: settingsSchema.srWeights, thresholds: settingsSchema.srThresholds, directionMode: settingsSchema.directionMode }).strict()
    .default(() => ({ weights: { ...DEFAULTS.rating.weights }, thresholds: defaultSrThresholds(), directionMode: DEFAULTS.rating.directionMode })),
  reversalWeights: reversalWeights.default(() => ({ ...DEFAULTS.reversal.weights })),
  impulseMode: z.enum(["move", "volatility"]).default(DEFAULTS.screener.impulse.mode),
  execution: z.enum(["takerTaker", "makerEntry"]).default("takerTaker"),
  baseline: z.boolean().default(true),
  calibrate: z.boolean().default(false),
}).strict().transform((p): BacktestParams => ({
  ...p,
  // one order and no repeats: the same choice is the same run
  symbols: p.symbols === "top50" ? p.symbols : [...new Set(p.symbols)].sort(),
  events: [...new Set(p.events)].sort(),
  from: floorToBar(p.from),
  to: floorToBar(p.to),
})).refine((p) => p.from < p.to, { message: "the period must hold at least one 5m candle", path: ["to"] })
  .refine((p) => p.to - p.from <= CFG.limits.days * DAY_MS, { message: `at most ${CFG.limits.days} days`, path: ["from"] })
  // the baseline of the plans keeps every minute of every coin in memory
  .refine((p) => !(p.baseline && p.events.includes("reversal")) || coinsOf(p) * (p.to - p.from) <= CFG.limits.planCoinDays * DAY_MS, {
    message: `Для разворотов слишком много данных: монет × дней должно быть не больше ${CFG.limits.planCoinDays}`, path: ["symbols"],
  })
  .refine((p) => !p.calibrate || p.events.includes("ratingTop") || p.events.includes("reversal"), { message: "the weights are fitted to ratingTop or reversal", path: ["calibrate"] });

type Variant = Pick<BacktestParams, "kTp" | "kSl" | "horizonBars" | "execution">;

/** The grid of PRD §12.3: every take, stop and time limit with both executions. */
export const GRID: readonly Variant[] = (["takerTaker", "makerEntry"] as const).flatMap((execution) =>
  CFG.grid.horizonBars.flatMap((horizonBars) => CFG.grid.kSl.flatMap((kSl) => CFG.grid.kTp.map((kTp) => ({ execution, horizonBars, kSl, kTp })))));

/** 5m candles that the longest trade of an event may last, those of the grid and of a Trade Plan included. */
export const longestBars = ({ horizonBars }: Pick<BacktestParams, "horizonBars">): number => Math.max(horizonBars, DEFAULTS.reversal.maxPlanBars, ...CFG.grid.horizonBars);

/**
 * The period without what is not over yet: its last event must have the whole time of its longest trade in closed candles, or a
 * repeat with the same parameters an hour later would find more trades. Our clock may be off by `clockMarginSec`. Null
 * when nothing is left.
 */
export function finishedPeriod(params: BacktestParams, nowMs: number): BacktestParams | null {
  const to = Math.min(params.to, floorToBar(nowMs - CFG.archive.clockMarginSec * 1000) - longestBars(params) * BAR_MS);
  return params.from < to ? { ...params, to } : null;
}

/** The shortest period that has a training and a test (PRD §12.4). */
export const CALIBRATION_DAYS = CFG.walkForward.trainDays + CFG.walkForward.testDays;

/** The days that the proposed weights of a run are fitted to: its last ones. */
export const lastTraining = ({ from, to }: Pick<BacktestParams, "from" | "to">): { from: number; to: number } =>
  ({ from: Math.max(from, to - CFG.walkForward.trainDays * DAY_MS), to });

/** Why the weights cannot be fitted over the period that is left of a run, in words for the trader; null when they can. */
export const calibrationProblem = ({ calibrate, from, to }: Pick<BacktestParams, "calibrate" | "from" | "to">): string | null =>
  calibrate && to - from < CALIBRATION_DAYS * DAY_MS ? `Для подбора весов нужно не меньше ${CALIBRATION_DAYS} законченных дней` : null;

/** Costs of a trade as a share of the price: the fees of both sides and the slippage (PRD §12.3: 0.13% by default, 0.10% with the maker entry). */
export const costOf = ({ execution, feeBps, makerFeeBps, slippageBps }: Pick<BacktestParams, "execution" | "feeBps" | "makerFeeBps" | "slippageBps">): number =>
  ((execution === "makerEntry" ? makerFeeBps : feeBps) + feeBps + slippageBps) / 10_000;
