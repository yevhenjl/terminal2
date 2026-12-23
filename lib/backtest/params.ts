import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import { symbolSchema } from "@/lib/exchange/symbol";
import type { BacktestParams } from "@/lib/types";

const CFG = DEFAULTS.backtest;
const DAY_MS = 86_400_000;
export const BAR_MS = 5 * 60_000;

const bps = z.number().min(0).max(100);
const barrier = z.number().positive().max(10);
const floorToBar = (t: number) => Math.floor(t / BAR_MS) * BAR_MS;

/**
 * Body of `POST /api/backtest` (PRD §12.5); only the symbols and the period are required. The period is cut to whole 5m
 * candles, so that a run may be repeated. What later tickets add (Hints, `ratingTop`, `reversal`, the maker entry, the
 * baseline: 43, 45) is refused instead of being ignored.
 */
export const backtestRequest = z.object({
  symbols: z.union([z.literal("top50"), z.array(symbolSchema).min(1).max(CFG.limits.symbols)]),
  from: z.number().int().positive(),
  to: z.number().int().positive(),
  events: z.array(z.enum(["breakout15m", "impulse5m"])).min(1).default(["breakout15m", "impulse5m"]),
  kTp: barrier.default(CFG.kTp),
  kSl: barrier.default(CFG.kSl),
  horizonBars: z.number().int().min(1).max(CFG.limits.horizonBars).default(CFG.horizonBars),
  feeBps: bps.default(CFG.feeBps.takerTaker.entry),
  slippageBps: bps.default(CFG.slippageBps.defaultBps),
  impulseMode: z.enum(["move", "volatility"]).default(DEFAULTS.screener.impulse.mode),
  execution: z.literal("takerTaker").default("takerTaker"),
  baseline: z.literal(false).default(false),
}).strict().transform((p): BacktestParams => ({
  ...p,
  // one order and no repeats: the same choice is the same run
  symbols: p.symbols === "top50" ? p.symbols : [...new Set(p.symbols)].sort(),
  events: [...new Set(p.events)].sort(),
  from: floorToBar(p.from),
  to: floorToBar(p.to),
})).refine((p) => p.from < p.to, { message: "the period must hold at least one 5m candle", path: ["to"] })
  .refine((p) => p.to - p.from <= CFG.limits.days * DAY_MS, { message: `at most ${CFG.limits.days} days`, path: ["from"] });

/**
 * The period without what is not over yet: its last Signal must have the whole time of its trade in closed candles, or a
 * repeat with the same parameters an hour later would find more trades. Our clock may be off by `clockMarginSec`. Null
 * when nothing is left.
 */
export function finishedPeriod(params: BacktestParams, nowMs: number): BacktestParams | null {
  const to = Math.min(params.to, floorToBar(nowMs - CFG.archive.clockMarginSec * 1000) - params.horizonBars * BAR_MS);
  return params.from < to ? { ...params, to } : null;
}

/** Costs of a trade as a share of the price: two fees and the slippage (PRD §12.3: 0.13% by default). */
export const costOf = ({ feeBps, slippageBps }: Pick<BacktestParams, "feeBps" | "slippageBps">): number => (2 * feeBps + slippageBps) / 10_000;
