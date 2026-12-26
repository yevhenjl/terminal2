import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import { zigzagWith, type ZigZag } from "@/lib/fib/zigzag";
import type { HtfLevels } from "@/lib/levels/zones";
import type { Candle, ReversalComponents, ReversalPlan, Side } from "@/lib/types";
import { PLAN_OUTCOMES, reversalRow, type EndedPlan, type OneMinuteState, type ReversalRow } from "./events";
import {
  exhaustionBounds, exhaustionComponents, exhaustionScore, isTrendFed, REVERSAL_COMPONENTS, type ExhaustionInput, type LiquidationPeak,
  type ReversalComponentKey, type ReversalWeights,
} from "./exhaustion";
import { atr5, beyond, findMove, M5_MS, type ImpulseAt, type Move, type Point } from "./leg";
import { breakEven, minuteLevels, paysOff, tradePlan } from "./plan";
import { minuteAtr } from "./trade-check";
import { breaksStructure, structureLevel, sweepsAtTop } from "./trigger";

const CFG = DEFAULTS.reversal;
const MIN_MS = 60_000;

/** What the server knows about one symbol at one second. */
export interface ReversalInput {
  closed5m: readonly Candle[];
  /** What the caller has worked out of the closed candles already: the backtest asks four times a minute. */
  known?: { atr: number | null; zigzag: ZigZag };
  forming5m: Candle | null;
  price: number;
  /** When `price` was surely the market's; without it, now. */
  priceAt?: number;
  impulse: ImpulseAt | null;
  oneMinute: OneMinuteState;
  /** Closed 1m candles and the forming one; null unless `oneMinute` is «ok». */
  candles1m: { closed: readonly Candle[]; forming: Candle | null } | null;
  levels: HtfLevels | null;
  /** Liquidated in the last minute by side, USDT; null = nobody watches them (history has none). */
  liquidations: Readonly<Record<Side, number>> | null;
  cascadeUsdt: number | null;
  funding8hPct: number | null;
  btcChg15mPct: number | null;
  /** OI change since a moment, %; null = unknown. */
  oiChangeSince: (t: number) => number | null;
  spreadBps: number | null;
  tickSize: string;
  riskUsdt: number;
  /** Taker fee a side, bps (setting). */
  takerFeeBps: number;
  /** Weights of E; those of App. B without it. */
  weights?: ReversalWeights;
}

/** A structure break or a sweep at the top of a Setup, whatever E was: `row` has E and its components at that moment, and the plan. */
export type StructureBreak = ReversalRow & { plan: ReversalPlan };

/** Why a Setup left without «Отмена»; goes to the journal. */
const OUTCOMES = [...PLAN_OUTCOMES, "newLeg"] as const;
export type ReversalOutcome = (typeof OUTCOMES)[number];

export type ReversalChange =
  /** The Setup began or its state changed. */
  | { type: "state"; row: ReversalRow; memo: ReversalMemo }
  | { type: "ended"; row: ReversalRow; memo: ReversalMemo; outcome: ReversalOutcome }
  /** «Истощение» with the level to watch, or without one when the 1m candles did not come: time for H23. */
  | { type: "announce"; row: ReversalRow; memo: ReversalMemo }
  /** The price reached TP1: no Hint, but the plan card and a restart have to know. */
  | { type: "tp1"; row: ReversalRow; memo: ReversalMemo };

/** What a restart needs beyond the row. */
const memoSchema = z.object({
  bAt: z.number(),
  prev: z.object({ from: z.object({ t: z.number(), price: z.number() }), to: z.object({ t: z.number(), price: z.number() }) }).nullable(),
  exhaustedSince: z.number().nullable(),
  oiLegPct: z.number().nullable(),
  /** ATR₅ at the Trigger: the «отмена» of the plan stands on it. */
  atr: z.number().nullable(),
  announced: z.boolean(),
});
export type ReversalMemo = z.infer<typeof memoSchema>;
/** The `payload` of a journal line. */
export const reversalLine = reversalRow.extend({
  // `tp1At` was in the memo until the page needed it too
  memo: memoSchema.extend({ tp1At: z.number().nullish() }), outcome: z.enum(OUTCOMES).optional(),
}).transform(({ memo: { tp1At, ...memo }, ...line }) => ({ ...line, memo, tp1At: line.tp1At ?? tp1At ?? null }));

interface Setup extends ReversalMemo {
  row: ReversalRow;
  up: boolean;
  /** Liquidations are watched since then. */
  liqFrom: number;
  liqPeak: LiquidationPeak | null;
  /** Open time of the last 1m and 5m candles judged for the Trigger. */
  judged1m: number;
  judged5m: number;
  /** When it was last evaluated. */
  seenAt: number;
  /** The structure broke while E was not sure to be 60: a later close is not that break any more. */
  missed: boolean;
}

/** A leg that had its Setup: another one may start only from a new extreme or a new leg. */
interface Done { up: boolean; b: Point; atr: number; at: number }

/**
 * The state machine of the Reversal Setups (PRD §10.7), at most one per symbol. Pure state: time and data come in, so the
 * backtest can drive it. «Тренд жив» → «Истощение» at E ≥ 60 (back below 40) → «Триггер» on a structure break or a sweep
 * → «Отмена» on a new extreme; or «Отмена» after 30 minutes without a Trigger.
 */
export class ReversalTracker {
  private readonly setups = new Map<string, Setup>();
  private readonly done = new Map<string, Done>();
  private readonly ended = new Map<string, EndedPlan>();
  /** When the server started; the backtest never restores. */
  private startedAt = -Infinity;

  /**
   * With `onBreak` it only looks: every break that would be a Trigger at some E is handed over, and the Setup goes on as if
   * nothing had happened. The backtest asks these what other weights of E would have made of them.
   */
  constructor(private readonly onBreak: ((found: StructureBreak) => void) | null = null) {}

  /** Every Setup, a cancelled one while it is on show. */
  rows(): ReversalRow[] {
    return [...this.setups.values()].map((s) => s.row);
  }

  /** The plans that ended in the last minutes, one per symbol. */
  endedPlans(): EndedPlan[] {
    return [...this.ended.values()];
  }

  row(symbol: string): ReversalRow | null {
    return this.setups.get(symbol)?.row ?? null;
  }

  /**
   * Setups that were open when the server stopped go on; a leg that had its Setup does not get another one. `lines`: the
   * last journal line of each, oldest first; `outcome` set when it had ended.
   */
  restore(lines: readonly { row: ReversalRow; memo: ReversalMemo; outcome?: ReversalOutcome }[], nowMs: number): void {
    this.startedAt = nowMs;
    for (const { row, memo, outcome } of lines) {
      const up = row.side === "short";
      if (outcome === "dropped") {
        this.setups.delete(row.symbol);
        continue;
      }
      if (outcome !== undefined || row.state === "cancelled") {
        this.setups.delete(row.symbol);
        this.done.set(row.symbol, { up, b: row.b, atr: memo.atr ?? 0, at: row.ts });
        continue;
      }
      this.done.delete(row.symbol);
      this.setups.set(row.symbol, { ...memo, row, up, liqFrom: nowMs, liqPeak: null, judged1m: -Infinity, judged5m: -Infinity, seenAt: nowMs, missed: false });
    }
  }

  /**
   * One second of one symbol. `input` null: no candles for it now. `followed`: it is in Focus or a Candidate; one that is
   * not begins no Setup and keeps the one it has for `keepMin`, a live plan until its end.
   */
  step(symbol: string, input: ReversalInput | null, followed: boolean, nowMs: number): ReversalChange[] {
    const out: ReversalChange[] = [];
    const atr = input && (input.known ? input.known.atr : atr5(input.closed5m));
    if (input && atr !== null) {
      const live = () => {
        const s = this.setups.get(symbol);
        return s && s.row.state !== "cancelled" ? s : null;
      };
      const had = live();
      if (had && (followed || had.row.state === "trigger")) had.seenAt = nowMs;
      if (had?.row.state === "trigger") this.followPlan(had, input, nowMs, out);
      else if (had) this.updateTop(had, input, nowMs);
      if (live()?.row.state !== "trigger") {
        if (followed) this.begin(symbol, input, atr, nowMs, out);
        const now = live();
        if (now) this.evaluate(now, input, atr, nowMs, out);
      }
    }
    this.expire(symbol, nowMs, out);
    return out;
  }

  /** A trade: the plan of a Trigger is judged at once, a new extreme cancels it without waiting for the next second. */
  onPrice(symbol: string, price: number, nowMs: number, priceAt = nowMs): ReversalChange[] {
    const setup = this.setups.get(symbol);
    const out: ReversalChange[] = [];
    if (setup?.row.state === "trigger") this.judgePlan(setup, { price, at: priceAt }, { lo: price, hi: price }, nowMs, out);
    return out;
  }

  private begin(symbol: string, input: ReversalInput, atr: number, nowMs: number, out: ReversalChange[]): void {
    const candles = input.forming5m ? [...input.closed5m, input.forming5m] : input.closed5m;
    const { known } = input;
    const zz = known && (input.forming5m ? zigzagWith(known.zigzag, known.atr, candles, DEFAULTS.fib.zigzag) : known.zigzag);
    const move = findMove(candles, atr, input.impulse, nowMs, zz);
    if (!move) return;
    const open = this.setups.get(symbol);
    if (open && open.row.state !== "cancelled" && !isNewLeg(move, open)) return;
    const done = this.done.get(symbol);
    if (done && !mayFollow(move, done, nowMs)) return;
    if (open && open.row.state !== "cancelled") this.end(open, "newLeg", nowMs, out);
    this.done.delete(symbol);
    const row: ReversalRow = {
      id: `reversal-${symbol}-${move.up ? "short" : "long"}-${nowMs}`, ts: nowMs, symbol, state: "trendAlive", e: 0, components: {}, reasons: [],
      calibrated: false, side: move.up ? "short" : "long", a: move.a, b: move.b, level: null, oneMinute: input.oneMinute, noData: [], since: nowMs, tp1At: null, history: null,
    };
    const setup: Setup = {
      row, up: move.up, bAt: Math.min(nowMs, move.b.t + M5_MS), prev: move.prev, exhaustedSince: null, oiLegPct: null, atr: null,
      announced: false, liqFrom: nowMs, liqPeak: null, judged1m: -Infinity, judged5m: -Infinity, seenAt: nowMs, missed: false,
    };
    this.setups.set(symbol, setup);
    this.score(setup, input, atr, nowMs);
    this.change(setup, "trendAlive", nowMs, out);
  }

  /** B goes on with the price until there is a Trigger. */
  private updateTop(s: Setup, { closed5m, forming5m, price }: ReversalInput, nowMs: number): void {
    const move = (t: number, extreme: number) => {
      if (!beyond(s.up, extreme, s.row.b.price)) return;
      s.row = { ...s.row, b: { t, price: extreme } };
      s.bAt = Math.min(nowMs, t + M5_MS);
      s.oiLegPct = null; // the OI of the longer leg
      s.missed = false;
    };
    // after a restart B can be many candles old
    const from = s.row.b.t;
    for (let i = closed5m.length - 1; i >= 0 && closed5m[i].t >= from; i--) {
      move(closed5m[i].t, s.up ? closed5m[i].h : closed5m[i].l);
    }
    if (forming5m) move(forming5m.t, s.up ? forming5m.h : forming5m.l);
    move(Math.floor(nowMs / M5_MS) * M5_MS, price);
  }

  /** E and its components as of now. */
  private score(s: Setup, input: ReversalInput, atr: number, nowMs: number): ExhaustionInput {
    this.readOi(s, input, nowMs);
    if (input.liquidations) this.watchLiquidations(s, input.liquidations[s.up ? "short" : "long"], nowMs);
    const one = input.candles1m;
    const x: ExhaustionInput = {
      up: s.up, a: s.row.a, b: s.row.b, prev: s.prev, bAt: s.bAt, atr, closed5m: input.closed5m, forming5m: input.forming5m,
      candles1m: one && (one.forming ? [...one.closed, one.forming] : one.closed),
      oiLegPct: s.oiLegPct, funding8hPct: input.funding8hPct, cascadeUsdt: input.cascadeUsdt, levels: input.levels, btcChg15mPct: input.btcChg15mPct,
      liquidation: input.liquidations === null ? null : s.liqPeak ?? (s.bAt >= s.liqFrom - DEFAULTS.liq.cascade.windowSec * 1000 ? "none" : null),
    };
    const values = exhaustionComponents(x);
    const components: Partial<ReversalComponents> = {};
    for (const key of REVERSAL_COMPONENTS) if (values[key]) components[key] = round(values[key].value, 2);
    const known = REVERSAL_COMPONENTS.filter((key) => values[key] !== undefined);
    const weights = input.weights ?? CFG.weights;
    s.row = {
      ...s.row, components, e: round(exhaustionScore(components, weights), 1), noData: REVERSAL_COMPONENTS.filter((key) => !known.includes(key)),
      // what weighs most first
      reasons: known.sort((p, q) => weights[q] * components[q]! - weights[p] * components[p]!).flatMap((key) => values[key]!.reason ?? []),
      oneMinute: input.oneMinute, level: one ? structureLevel(one.closed, x) : null,
    };
    return x;
  }

  private watchLiquidations(s: Setup, usdt: number, nowMs: number): void {
    // a cascade far from B is not the one at the top, however large it was
    if (s.liqPeak && Math.abs(s.liqPeak.at - s.bAt) > CFG.liq.nearTopMin * MIN_MS) s.liqPeak = null;
    if (usdt > (s.liqPeak?.usdt ?? 0)) s.liqPeak = { at: nowMs, usdt, fadedAt: null };
    else if (s.liqPeak && s.liqPeak.fadedAt === null && usdt < CFG.liq.fadeFrac * s.liqPeak.usdt) s.liqPeak.fadedAt = nowMs;
  }

  /** «Тренд жив» and «Истощение»: E, the Trigger, the time that is left for it. */
  private evaluate(s: Setup, input: ReversalInput, atr: number, nowMs: number, out: ReversalChange[]): void {
    if (this.onBreak) {
      this.look(s, input, atr, nowMs, this.onBreak);
      if (nowMs - s.bAt >= CFG.cancel.noTriggerMin * MIN_MS) this.cancel(s, s.row.b, atr, nowMs, out);
      return;
    }
    const x = this.score(s, input, atr, nowMs);
    const fed = isTrendFed(x);
    const e = this.sureE(s, x, input, nowMs);
    // an OI that is late may have grown: then the trend is alive as long as its CVD is at its high
    const mayBeFed = fed || (e.late.includes("oiFunding") && isTrendFed({ ...x, oiLegPct: Infinity }));
    if (s.row.state === "trendAlive" && e.min >= CFG.exhaustionMin && !mayBeFed) {
      s.exhaustedSince = nowMs;
      this.change(s, "exhaustion", nowMs, out);
    } else if (s.row.state === "exhaustion" && (e.max < CFG.trendAliveBelow || fed)) {
      s.exhaustedSince = null;
      this.change(s, "trendAlive", nowMs, out);
    }
    if (s.row.state === "exhaustion") {
      if (!s.announced && (s.row.level !== null || nowMs - s.exhaustedSince! >= CFG.hintLevelWaitSec * 1000)) {
        s.announced = true;
        out.push({ type: "announce", row: s.row, memo: memoOf(s) });
      }
      const { level } = s.row;
      if (s.missed && level !== null && beyond(s.up, input.price, level)) s.missed = false; // back above it: it can break anew
      let entry = this.triggerClose(s, input, atr, nowMs);
      if (entry && (s.missed || e.min < CFG.exhaustionMin)) {
        s.missed = true;
        entry = null;
      }
      const plan = entry === null ? null : planOf(s, input, entry, atr, nowMs);
      if (plan) {
        s.atr = atr;
        s.row = { ...s.row, plan, reasons: [...planNotes(plan), ...s.row.reasons], trigger: entry!.by };
        this.change(s, "trigger", nowMs, out);
        return;
      }
    }
    if (nowMs - Math.max(s.bAt, s.exhaustedSince ?? -Infinity) >= CFG.cancel.noTriggerMin * MIN_MS) this.cancel(s, s.row.b, atr, nowMs, out);
  }

  /**
   * Between what E lies while components are late: right after a start the levels and BTC's 15 minutes are not in yet, the
   * liquidations at a B from before it were not watched, and the OI of a leg that began before it is not known. E without
   * them is not the E of before the start (47 became 67), so a state changes only when it would with any value of theirs.
   */
  private sureE({ row, bAt }: Setup, { oiLegPct }: ExhaustionInput, input: ReversalInput, nowMs: number): { min: number; max: number; late: ReversalComponentKey[] } {
    const settling = nowMs - this.startedAt < CFG.settleMin * MIN_MS;
    const late = row.noData.filter((key) => {
      if (key === "liq") return input.liquidations !== null && bAt < this.startedAt;
      if (key === "oiFunding") return oiLegPct === null && row.a.t < this.startedAt;
      return settling && (key === "level" || (key === "btc" && row.symbol !== DEFAULTS.rating.benchmark));
    });
    if (late.length === 0) return { min: row.e, max: row.e, late };
    return { ...exhaustionBounds(row.components, input.weights ?? CFG.weights, late), late };
  }

  /** The state machine without its states: a break is told whatever E is; E is worked out only for those. */
  private look(s: Setup, input: ReversalInput, atr: number, nowMs: number, onBreak: (found: StructureBreak) => void): void {
    this.readOi(s, input, nowMs);
    const entry = this.triggerClose(s, input, atr, nowMs);
    if (!entry) return;
    const { level } = s.row;
    if (isTrendFed(this.score(s, input, atr, nowMs))) return;
    const plan = planOf(s, input, entry, atr, nowMs);
    if (plan) onBreak({ ...s.row, level, ts: nowMs, plan });
  }

  /** ΔOI over A → B is known only while B is being made: later it would hold what happened after the top. */
  private readOi(s: Setup, input: ReversalInput, nowMs: number): void {
    if (s.oiLegPct === null && nowMs - s.bAt < M5_MS) s.oiLegPct = input.oiChangeSince(s.row.a.t);
  }

  /**
   * The candle that triggers, as its close and the time of it, or null: a 1m close that breaks the structure, or a 5m one that completes a
   * sweep at the top (H22). Only with the 1m candles in, E ≥ 60, and right after the close; each candle is judged once.
   */
  private triggerClose(s: Setup, { closed5m, candles1m, levels, price }: ReversalInput, atr: number, nowMs: number): { price: number; t: number; by: "break" | "sweep" } | null {
    if (!candles1m || (!this.onBreak && s.row.e < CFG.exhaustionMin)) return null;
    const move = { up: s.up, a: s.row.a, b: s.row.b };
    const fresh = (k: Candle | undefined, tfMs: number, judged: number): k is Candle =>
      k !== undefined && k.t > judged && nowMs - (k.t + tfMs) <= CFG.trigger.closeFreshSec * 1000;
    // the top is being made right now: a close from before it broke nothing
    const { forming } = candles1m;
    if (!beyond(s.up, s.row.b.price, price) || (forming && !beyond(s.up, s.row.b.price, s.up ? forming.h : forming.l))) return null;
    const minute = candles1m.closed.at(-1);
    if (fresh(minute, MIN_MS, s.judged1m) && minute.t >= s.row.b.t) {
      s.judged1m = minute.t;
      // the structure as it stood before this close
      const level = structureLevel(candles1m.closed.slice(0, -1), move) ?? s.row.level;
      if (level !== null && breaksStructure(minute.c, level, move, atr)) {
        s.row = { ...s.row, level };
        return { price: minute.c, t: minute.t + MIN_MS, by: "break" };
      }
    }
    const five = closed5m.at(-1);
    if (fresh(five, M5_MS, s.judged5m)) {
      s.judged5m = five.t;
      if (sweepsAtTop(closed5m, levels, move)) return { price: five.c, t: five.t + M5_MS, by: "sweep" };
    }
    return null;
  }

  private followPlan(s: Setup, { closed5m, forming5m, candles1m, price, priceAt }: ReversalInput, nowMs: number, out: ReversalChange[]): void {
    // candles that opened after the Trigger: what the trades' stream missed (a lost connection, a restart). The minute after
    // the trigger candle opened a few seconds before it
    const minutes = candles1m ? [...candles1m.closed.slice(-CFG.maxPlanBars * 5), ...(candles1m.forming ? [candles1m.forming] : [])] : [];
    const since = [
      ...minutes.filter((k) => k.t >= s.row.ts - CFG.trigger.closeFreshSec * 1000),
      ...[...closed5m.slice(-CFG.maxPlanBars), ...(forming5m ? [forming5m] : [])].filter((k) => k.t >= s.row.ts),
    ];
    let [lo, hi] = [price, price];
    for (const k of since) {
      lo = Math.min(lo, k.l);
      hi = Math.max(hi, k.h);
    }
    this.judgePlan(s, { price, at: priceAt ?? nowMs }, { lo, hi }, nowMs, out);
  }

  /** `seen`: the range the price has gone through, `now`: where it is, and since when that is known. */
  private judgePlan(s: Setup, now: { price: number; at: number }, { lo, hi }: { lo: number; hi: number }, nowMs: number, out: ReversalChange[]): void {
    const plan = s.row.plan!;
    const [worst, best] = s.up ? [hi, lo] : [lo, hi];
    // «цена обновила вершину B + 0,2·ATR₅»
    const limit = s.row.b.price + (s.up ? 1 : -1) * CFG.cancel.newExtremeAtr * s.atr!;
    if (!beyond(!s.up, worst, limit)) {
      const top = s.row.b;
      s.row = { ...s.row, b: { t: Math.floor(nowMs / M5_MS) * M5_MS, price: worst } };
      return this.cancel(s, top, s.atr!, nowMs, out);
    }
    const reached = (tp: number) => !beyond(s.up, best, tp);
    if (reached(plan.tp[2])) return this.end(s, "tp3", nowMs, out);
    // a TP1 nearer than the costs does not arm the stop at break-even until the price is past that too
    const even = breakEven(plan);
    const { tp1At } = s.row;
    if (tp1At === null && reached(plan.tp[0]) && reached(even)) {
      s.row = { ...s.row, tp1At: nowMs };
      out.push({ type: "tp1", row: s.row, memo: memoOf(s) });
    }
    // after TP1 the stop stands at break-even; a range, or a price that came late, may be from before TP1
    else if (tp1At !== null && now.at >= tp1At && !beyond(!s.up, now.price, even)) return this.end(s, "breakEven", nowMs, out);
    const bars = (nowMs - s.row.ts) / M5_MS;
    if (s.row.tp1At === null && bars >= CFG.timeStopBars) this.end(s, "timeStop", nowMs, out);
    else if (bars >= CFG.maxPlanBars) this.end(s, "expired", nowMs, out);
  }

  /** `top`: B as the Setup had it; a new extreme beyond that one may start the next. */
  private cancel(s: Setup, top: Point, atr: number, nowMs: number, out: ReversalChange[]): void {
    this.done.set(s.row.symbol, { up: s.up, b: top, atr, at: nowMs });
    this.change(s, "cancelled", nowMs, out);
  }

  private change(s: Setup, state: ReversalRow["state"], nowMs: number, out: ReversalChange[]): void {
    s.row = { ...s.row, state, ts: nowMs };
    out.push({ type: "state", row: s.row, memo: memoOf(s) });
  }

  private end(s: Setup, outcome: ReversalOutcome, nowMs: number, out: ReversalChange[]): void {
    this.setups.delete(s.row.symbol);
    if (outcome !== "dropped") this.done.set(s.row.symbol, { up: s.up, b: s.row.b, atr: s.atr ?? 0, at: nowMs });
    const { id, symbol, plan } = s.row;
    if (plan && outcome !== "newLeg") this.ended.set(symbol, { id, symbol, ts: nowMs, outcome, plan });
    out.push({ type: "ended", row: s.row, memo: memoOf(s), outcome });
  }

  /** A cancelled Setup and an ended plan leave after `showMin`, one nobody follows after `keepMin`; an old leg is forgotten. */
  private expire(symbol: string, nowMs: number, out: ReversalChange[]): void {
    const setup = this.setups.get(symbol);
    if (setup?.row.state === "cancelled") {
      if (nowMs - setup.row.ts >= CFG.cancel.showMin * MIN_MS) this.setups.delete(symbol);
    } else if (setup && nowMs - setup.seenAt >= CFG.keepMin * MIN_MS) this.end(setup, "dropped", nowMs, out);
    const ended = this.ended.get(symbol);
    if (ended && nowMs - ended.ts >= CFG.cancel.showMin * MIN_MS) this.ended.delete(symbol);
    const done = this.done.get(symbol);
    if (done && nowMs - done.at >= CFG.restoreLookbackMin * MIN_MS) this.done.delete(symbol);
  }

  /** Symbols with a Setup or an ended plan, on show or not over yet. */
  symbols(): string[] {
    return [...new Set([...this.setups.keys(), ...this.ended.keys()])];
  }
}

const memoOf = ({ bAt, prev, exhaustedSince, oiLegPct, atr, announced }: Setup): ReversalMemo =>
  ({ bAt, prev, exhaustedSince, oiLegPct, atr, announced });

const round = (x: number, digits: number) => Number(x.toFixed(digits));

/** The other way, or a leg that began after the first one had ended at a top: it stands on an A of its own. */
function isNewLeg(move: Move, { up, row }: Setup): boolean {
  if (move.up !== up) return move.a.t >= row.b.t;
  return move.prev !== null && move.a.t > row.a.t && move.prev.to.t > row.a.t && move.b.t >= row.b.t;
}

function mayFollow(move: Move, done: Done, nowMs: number): boolean {
  if (move.up !== done.up) return move.a.t >= done.b.t;
  if (move.a.t > done.b.t) return true;
  const passed = move.up ? move.b.price - done.b.price : done.b.price - move.b.price;
  return nowMs - done.at >= CFG.cancel.reraiseSec * 1000 && passed >= CFG.cancel.newExtremeAtr * done.atr && passed > 0;
}

function planOf(s: Setup, input: ReversalInput, entry: { price: number; t: number }, atr: number, nowMs: number): ReversalPlan | null {
  const { closed, forming } = input.candles1m!;
  const minutes = forming ? [...closed, forming] : closed;
  const { a, b, side } = s.row;
  return tradePlan({
    side, entry: entry.price, entryT: entry.t, a, b, atr, tickSize: input.tickSize, spreadBps: input.spreadBps, takerFeeBps: input.takerFeeBps, riskUsdt: input.riskUsdt, zones: input.levels?.zones ?? [],
    atr1m: minuteAtr(closed, nowMs), ...minuteLevels(minutes, { a, b, atr, entryT: nowMs }),
  });
}

function planNotes(plan: ReversalPlan): string[] {
  return [...(plan.wideStop ? ["стоп слишком широкий"] : []), ...(paysOff(plan) ? [] : ["не окупает издержки"])];
}
