import type { SeriesMarker, Time } from "lightweight-charts";
import { tfMs } from "@/lib/chart/countdown";
import type { Hint } from "@/lib/types";
import { severityRank } from "./rules";
import { SEVERITY_STYLE } from "./style";

/** The moment a Hint is about: when it was raised, but inside the rule's own candle (H03 comes just after its close). */
export function hintMoment({ ts, tf, candleTime }: Hint): number {
  return tf === undefined || candleTime === undefined ? ts : Math.min(ts, candleTime + tfMs(tf) - 1);
}

/** One rule on one candle of the chart. */
export interface HintMark {
  /** Marker id on the chart, for the hover. */
  id: string;
  /** Open time of the candle, ms. */
  t: number;
  ruleId: string;
  /** Oldest first. */
  hints: Hint[];
}

/** The symbol's Hints (newest first) on the candles the chart holds, in candle order; repeats of a rule share a mark. */
export function hintMarks(
  hints: readonly Hint[], symbol: string, candles: readonly { t: number }[], candleMs: number,
): HintMark[] {
  const marks = new Map<string, HintMark>();
  if (hints.length === 0) return [];
  const known = new Set(candles.map((c) => c.t));
  for (const hint of hints) {
    const t = Math.floor(hintMoment(hint) / candleMs) * candleMs;
    if (hint.symbol !== symbol || !known.has(t)) continue;
    const id = `hint|${t}|${hint.ruleId}`;
    const mark = marks.get(id);
    if (mark) mark.hints.unshift(hint);
    else marks.set(id, { id, t, ruleId: hint.ruleId, hints: [hint] });
  }
  return [...marks.values()].sort((a, b) => a.t - b.t || a.ruleId.localeCompare(b.ruleId));
}

/** An arrow along the Hint's side (`payload.side`), a circle for a Hint without one; the rule ID as its text. */
export function hintMarkers(marks: readonly HintMark[]): SeriesMarker<Time>[] {
  return marks.map(({ id, t, ruleId, hints }) => {
    const { side } = hints.at(-1)!.payload;
    const worst = hints.reduce((a, b) => (severityRank(b.severity) > severityRank(a.severity) ? b : a));
    return {
      id, time: (t / 1000) as Time, text: ruleId, color: SEVERITY_STYLE[worst.severity].color,
      ...(side === "long" ? { position: "belowBar", shape: "arrowUp" }
        : side === "short" ? { position: "aboveBar", shape: "arrowDown" }
        : { position: "aboveBar", shape: "circle" }),
    };
  });
}
