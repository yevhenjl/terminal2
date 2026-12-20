// Judges a 24 h run again from its raw samples, e.g. with another target:
//   bun run soak:report data/soak/<start> [--latency-target 300] [--hours 24] [--interval 60]
// The plan of the run comes from its plan.json (written by `bun run soak`); flags override it, and a run without
// plan.json is taken as the defaults (24 h, a sample every 60 s). The run's own report.md stays as it was: the
// result goes to report-recomputed.md and summary-recomputed.json next to it, and is printed.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatSoakReport, SOAK_TARGETS, summarizeSoak, type SoakPlan, type SoakSample, type SoakTargets } from "../lib/soak/summary";

const USAGE = "usage: bun run soak:report data/soak/<start> [--latency-target 1000] [--hours 24] [--interval 60]";

function fail(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(64);
}

function flag(name: string): number | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = Number(process.argv[i + 1]);
  if (!(value > 0)) fail(`--${name} must be a positive number`);
  return value;
}

const dir = process.argv[2];
if (!dir || dir.startsWith("--")) fail("the run's folder is missing");
const samplesFile = join(dir, "samples.jsonl");
if (!existsSync(samplesFile)) fail(`${samplesFile} does not exist`);

const saved = existsSync(join(dir, "plan.json"))
  ? (JSON.parse(readFileSync(join(dir, "plan.json"), "utf8")) as { plan?: Partial<SoakPlan>; targets?: Partial<SoakTargets> })
  : {};
const plan: SoakPlan = {
  hours: flag("hours") ?? saved.plan?.hours ?? 24,
  intervalSec: flag("interval") ?? saved.plan?.intervalSec ?? 60,
};
const targets: SoakTargets = {
  ...SOAK_TARGETS, ...saved.targets, ...(flag("latency-target") !== undefined && { priceLatencyMs: flag("latency-target")! }),
};

// a run that was killed can leave a cut last line: skip what does not parse, and say how much
let skipped = 0;
const samples: SoakSample[] = [];
for (const line of readFileSync(samplesFile, "utf8").split("\n")) {
  if (line.trim() === "") continue;
  try {
    samples.push(JSON.parse(line) as SoakSample);
  } catch {
    skipped++;
  }
}
if (skipped > 0) console.error(`skipped ${skipped} line(s) that are not JSON`);
if (samples.length === 0) fail(`${samplesFile} holds no samples`);

const summary = summarizeSoak(samples, plan, targets);
const report = formatSoakReport(summary);
writeFileSync(join(dir, "report-recomputed.md"), report);
writeFileSync(join(dir, "summary-recomputed.json"), JSON.stringify({ plan, targets, ...summary }, null, 2));
console.log(report);
process.exitCode = summary.ok ? 0 : 1;
