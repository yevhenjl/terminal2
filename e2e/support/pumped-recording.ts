import { readFileSync, writeFileSync } from "node:fs";

export interface Pump {
  symbol: string;
  /** Recorded time of the first step, ms from the start of the recording. */
  startMs: number;
  /** Recorded time between steps, ms. */
  stepMs: number;
  /** Each step multiplies the price by (1 + stepPct / 100). */
  stepPct: number;
}

/**
 * The committed recording with a synthetic staircase pump of one symbol spliced into `!miniTicker@arr`:
 * from `startMs` on, its last price (and high) grow by `stepPct` every `stepMs` of recorded time. A real
 * 30-minute recording rarely holds a 5% move; with steps of more than the 2.5-point repeat step, every
 * step is a new Impulse Signal (PRD §10.2), so a page that connects at any moment still gets one.
 * Writes the result to `out` and returns it.
 */
export function writePumpedRecording(out: string, pump: Pump, source = "fixtures/recording.jsonl"): string {
  const factor = (t: number) => (t < pump.startMs ? 1 : (1 + pump.stepPct / 100) ** (Math.floor((t - pump.startMs) / pump.stepMs) + 1));
  const lines = readFileSync(source, "utf8").split("\n").map((line) => {
    if (!line.includes('"!miniTicker@arr"')) return line;
    const entry = JSON.parse(line) as { t: number; stream: string; data: { s: string; c: string; h: string }[] };
    if (entry.stream !== "!miniTicker@arr") return line;
    const k = factor(entry.t);
    if (k === 1) return line;
    for (const row of entry.data) {
      if (row.s !== pump.symbol) continue;
      row.c = String(Number(row.c) * k);
      row.h = String(Math.max(Number(row.h), Number(row.c)));
    }
    return JSON.stringify(entry);
  });
  writeFileSync(out, lines.join("\n"));
  return out;
}
