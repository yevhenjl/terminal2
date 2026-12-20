// Writes the report of a 24 h run again from its raw samples, e.g. with another target:
//   bun run soak:report data/soak/<start> [--hours 24] [--interval 60] [--latency-target 1000]
// Rewrites report.md and summary.json in that folder and prints the report.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatSoakReport, SOAK_TARGETS, summarizeSoak, type SoakSample } from "../lib/soak/summary";

const dir = process.argv[2];
function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  const value = i >= 0 ? Number(process.argv[i + 1]) : fallback;
  if (!(value > 0)) {
    console.error(`--${name} must be a positive number`);
    process.exit(64);
  }
  return value;
}
if (!dir || dir.startsWith("--")) {
  console.error("usage: bun run soak:report data/soak/<start> [--hours 24] [--interval 60] [--latency-target 1000]");
  process.exit(64);
}

const samples = readFileSync(join(dir, "samples.jsonl"), "utf8")
  .split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as SoakSample);
const summary = summarizeSoak(
  samples,
  { hours: arg("hours", 24), intervalSec: arg("interval", 60) },
  { ...SOAK_TARGETS, priceLatencyMs: arg("latency-target", SOAK_TARGETS.priceLatencyMs) },
);
const report = formatSoakReport(summary);
writeFileSync(join(dir, "report.md"), report);
writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2));
console.log(report);
process.exitCode = summary.ok ? 0 : 1;
