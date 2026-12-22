import type { Hint, TF } from "@/lib/types";
import { makeHint, type HintPayload, type HintRule } from "./rules";

interface RuleState {
  /** What the condition held with at the last evaluation; null when it did not hold. */
  held: HintPayload | null;
  /** The Hint raised in the current run of the condition, or null (it came back within the cooldown). */
  hint: Hint | null;
  raisedAt: number;
}

export interface HintStep {
  raised: Hint[];
  /** Hints whose condition stopped holding, or that a repeat replaced. */
  ended: Hint[];
}

const stateKey = (ruleId: string, symbol: string, tf: TF | undefined) => `${ruleId}|${symbol}|${tf ?? ""}`;

/**
 * Evaluates rule Hints (PRD §11.2), in the browser and in the screener alike. One state per rule, symbol and timeframe:
 * a Hint repeats no sooner than the rule's cooldown, also when its condition went away and came back. Pure state: time
 * comes in as `nowMs`.
 */
export class HintEngine<Ctx> {
  private readonly states = new Map<string, RuleState>();

  constructor(private readonly rules: readonly HintRule<Ctx>[]) {}

  /** Hints raised before a restart: their cooldowns go on. */
  restore(raised: readonly Pick<Hint, "ruleId" | "symbol" | "tf" | "ts">[]): void {
    for (const { ruleId, symbol, tf, ts } of raised) {
      const key = stateKey(ruleId, symbol, tf);
      if (ts > (this.states.get(key)?.raisedAt ?? -Infinity)) this.states.set(key, { held: null, hint: null, raisedAt: ts });
    }
  }

  step(at: { symbol: string; tf?: TF }, ctx: Ctx, nowMs: number, enabled: (ruleId: string) => boolean = () => true): HintStep {
    const out: HintStep = { raised: [], ended: [] };
    for (const rule of this.rules) {
      const tf = rule.anyTf ? undefined : (rule.tf ?? at.tf);
      const key = stateKey(rule.id, at.symbol, tf);
      const state = this.states.get(key);
      const held = state?.held ?? null;
      const payload = enabled(rule.id) ? rule.evaluate({ ...ctx, active: held !== null, held }) : null;
      if (payload === null) {
        if (state) this.end(state, out.ended);
        continue;
      }
      // another variant took over (the other side is liquidated now): what the Hint says is no longer so
      if (state && held && rule.variant && rule.variant(held) !== rule.variant(payload)) this.end(state, out.ended);
      const due = !state || (rule.cooldownSec > 0 ? nowMs - state.raisedAt >= rule.cooldownSec * 1000 : held === null);
      // the hysteresis only keeps a Hint; a repeat has to reach the full threshold like the first one
      const fresh = !due ? null : held === null ? payload : rule.evaluate({ ...ctx, active: false, held: null });
      if (fresh === null) {
        if (state) state.held = payload;
        continue;
      }
      const hint = makeHint({ ruleId: rule.id, severity: rule.severity, ts: nowMs, symbol: at.symbol, tf, payload: fresh });
      if (state?.hint) out.ended.push(state.hint); // the repeat takes the place of the one before it
      this.states.set(key, { held: fresh, hint, raisedAt: nowMs });
      out.raised.push(hint);
    }
    return out;
  }

  /** Nothing is evaluated for these any more (the chart moved on): every Hint still holding ends; cooldowns stay. */
  release(): Hint[] {
    const ended: Hint[] = [];
    for (const state of this.states.values()) this.end(state, ended);
    return ended;
  }

  private end(state: RuleState, ended: Hint[]): void {
    if (state.hint) ended.push(state.hint);
    state.held = null;
    state.hint = null;
  }
}
