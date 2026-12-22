import { tfMs } from "@/lib/chart/countdown";
import type { Hint, TF } from "@/lib/types";
import { makeHint, type HintPayload, type HintRule } from "./rules";

interface RuleState {
  /** What the condition held with at the last evaluation; null when it did not hold. */
  held: HintPayload | null;
  /** The Hint raised in the current run of the condition, or null (it came back within the cooldown). */
  hint: Hint | null;
  raisedAt: number;
  /** `HintRule.left` was so at some moment since then. */
  left?: boolean;
}

export interface HintStep {
  raised: Hint[];
  /** Hints whose condition stopped holding, or that a repeat replaced. */
  ended: Hint[];
}

/** When a rule last raised a Hint, by the key and level of its state. */
export interface RaisedAt { key: string; level: string; at: number }

const stateKey = (ruleId: string, symbol: string, tf: TF | undefined) => `${ruleId}|${symbol}|${tf ?? ""}`;

/**
 * Evaluates rule Hints (PRD §11.2), in the browser and in the screener alike. One state per rule, symbol and timeframe
 * (or per level, for a rule about price levels): a Hint repeats no sooner than the rule's cooldown, also when its
 * condition went away and came back. Pure state: time comes in as `nowMs`.
 */
export class HintEngine<Ctx> {
  /** By rule, symbol and timeframe, then by level (`HintRule.split`; "" for a rule without levels). */
  private readonly states = new Map<string, Map<string, RuleState>>();

  constructor(private readonly rules: readonly HintRule<Ctx>[]) {}

  /** Hints raised before a restart: their cooldowns go on. */
  restore(raised: readonly Pick<Hint, "ruleId" | "symbol" | "tf" | "ts">[]): void {
    this.recall(raised.map(({ ruleId, symbol, tf, ts }) => ({ key: stateKey(ruleId, symbol, tf), level: "", at: ts })));
  }

  /** What `raisedSince` gave before a reload of the page. */
  recall(raised: readonly RaisedAt[]): void {
    for (const { key, level, at } of raised) {
      const levels = this.states.get(key) ?? new Map<string, RuleState>();
      if (at > (levels.get(level)?.raisedAt ?? -Infinity)) this.states.set(key, levels.set(level, { held: null, hint: null, raisedAt: at }));
    }
  }

  raisedSince(sinceMs: number): RaisedAt[] {
    return [...this.states].flatMap(([key, levels]) =>
      [...levels].flatMap(([level, { raisedAt: at }]) => (at >= sinceMs ? [{ key, level, at }] : [])));
  }

  step(at: { symbol: string; tf?: TF }, ctx: Ctx, nowMs: number, enabled: (ruleId: string) => boolean = () => true): HintStep {
    const out: HintStep = { raised: [], ended: [] };
    for (const rule of this.rules) {
      const tf = rule.anyTf ? undefined : (rule.tf ?? at.tf);
      // a level is the same one on every timeframe, and so is its cooldown
      const key = stateKey(rule.id, at.symbol, rule.split ? undefined : tf);
      const on = enabled(rule.id);
      if (!rule.split) {
        this.evaluate(rule, key, "", { symbol: at.symbol, tf }, on ? ctx : null, nowMs, out);
        continue;
      }
      const levels = on ? rule.split(ctx) : new Map<string, Ctx>();
      for (const [level, state] of this.states.get(key) ?? []) if (!levels.has(level)) this.end(state, out.ended);
      for (const [level, narrowed] of levels) this.evaluate(rule, key, level, { symbol: at.symbol, tf }, narrowed, nowMs, out);
    }
    return out;
  }

  /** One rule, on one level if it has any; `ctx` null = the rule is off. */
  private evaluate(
    rule: HintRule<Ctx>, key: string, level: string, { symbol, tf }: { symbol: string; tf?: TF }, ctx: Ctx | null, nowMs: number, out: HintStep,
  ): void {
    const state = this.states.get(key)?.get(level);
    const held = state?.held ?? null;
    // our clock ran ahead when it was raised and was put right since: the cooldown must not wait for that moment
    if (state) state.raisedAt = Math.min(state.raisedAt, nowMs);
    if (state && ctx && !state.left) state.left = rule.left?.(ctx, state.raisedAt);
    const payload = ctx && rule.evaluate({ ...ctx, active: held !== null, held });
    if (ctx === null || payload === null) {
      if (state) this.end(state, out.ended);
      return;
    }
    // another variant took over (the other side is liquidated now): what the Hint says is no longer so
    if (state && held && rule.variant && rule.variant(held) !== rule.variant(payload)) this.end(state, out.ended);
    // the hysteresis only keeps a Hint; a repeat has to reach the full threshold like the first one
    const due = isDue(rule, state, held, tf, nowMs) && (!state || !rule.left || state.left);
    const fresh = !due ? null
      : held === null ? payload : rule.evaluate({ ...ctx, active: false, held: null });
    if (fresh === null) {
      if (state) state.held = payload;
      return;
    }
    const hint = makeHint({
      ruleId: rule.id, severity: rule.severity, ts: nowMs, symbol, tf, payload: fresh, ...(level !== "" && { level }),
      ...(typeof fresh.candle === "number" && { candleTime: fresh.candle }),
    });
    if (state?.hint) out.ended.push(state.hint); // the repeat takes the place of the one before it
    const levels = this.states.get(key) ?? new Map<string, RuleState>();
    this.states.set(key, levels.set(level, { held: fresh, hint, raisedAt: nowMs }));
    out.raised.push(hint);
  }

  /** Nothing is evaluated for these any more (the chart moved on): every Hint still holding ends; cooldowns stay. */
  release(): Hint[] {
    const ended: Hint[] = [];
    for (const levels of this.states.values()) for (const state of levels.values()) this.end(state, ended);
    return ended;
  }

  private end(state: RuleState, ended: Hint[]): void {
    if (state.hint) ended.push(state.hint);
    state.held = null;
    state.hint = null;
  }
}

/** May the rule raise a Hint now? `held`: what its condition held with before this evaluation. */
function isDue(
  rule: Pick<HintRule<never>, "cooldownSec" | "cooldownBars" | "oncePerRun">, state: RuleState | undefined, held: HintPayload | null,
  tf: TF | undefined, nowMs: number,
): boolean {
  if (!state) return true;
  const cooldownMs = rule.cooldownBars !== undefined && tf ? rule.cooldownBars * tfMs(tf) : rule.cooldownSec * 1000;
  if (cooldownMs === 0) return held === null;
  return nowMs - state.raisedAt >= cooldownMs && !(rule.oncePerRun && state.hint);
}
