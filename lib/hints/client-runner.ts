import { DEFAULTS } from "@/config/defaults";
import type { Hint, TF } from "@/lib/types";
import { HintEngine } from "./engine";
import { CLIENT_RULES, type ClientHintContext, type HintRule } from "./rules";

export interface ClientHintRunnerOptions {
  /** The chart in front of the trader. */
  chart: () => { symbol: string; tf: TF };
  context: () => ClientHintContext;
  /** Exchange time, ms. */
  now: () => number;
  enabled: (ruleId: string) => boolean;
  onRaised: (hints: Hint[]) => void;
  onEnded: (hints: Hint[]) => void;
  rules?: readonly HintRule<ClientHintContext>[];
}

/** Evaluates the client rules (PRD §11.2) once a second and, through `evaluate`, at once when a
 * candle closes or the chart's data goes stale. */
export class ClientHintRunner {
  private readonly engine: HintEngine<ClientHintContext>;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastChart = "";

  constructor(private readonly opts: ClientHintRunnerOptions) {
    this.engine = new HintEngine(opts.rules ?? CLIENT_RULES);
  }

  start(): void {
    this.timer ??= setInterval(() => this.run(), DEFAULTS.hints.evalThrottleMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  evaluate(): void {
    if (this.timer) this.run();
  }

  private run(): void {
    const { chart, context, now, enabled, onRaised, onEnded } = this.opts;
    const at = chart();
    const key = `${at.symbol}|${at.tf}`;
    // the old chart's conditions are not watched any more: their cards go
    const released = key === this.lastChart ? [] : this.engine.release();
    this.lastChart = key;
    const { raised, ended } = this.engine.step(at, context(), now(), enabled);
    if (released.length + ended.length > 0) onEnded([...released, ...ended]);
    if (raised.length > 0) onRaised(raised);
  }
}
