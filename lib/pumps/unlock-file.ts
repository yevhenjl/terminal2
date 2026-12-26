import { readFileSync, statSync } from "node:fs";
import type { Logger } from "@/lib/log";
import { DAY_MS } from "./series";

/** An unlock whose date is known, not calculated. */
export interface DatedUnlock { day: number; sharePct: number | null }

/**
 * Unlock dates written down by hand, a line each: `SAHARA,2026-12-26,3.14`: ticker, UTC day and, when known, the percent of the
 * circulating supply. A ticker is that of the contract without USDT; empty lines and lines from `#` on are skipped. Returns the
 * numbers of the lines that could not be read too.
 */
export function parseUnlocks(text: string): { unlocks: Map<string, DatedUnlock[]>; bad: number[] } {
  const unlocks = new Map<string, DatedUnlock[]>();
  const bad: number[] = [];
  text.replace(/^\uFEFF/, "").split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const [ticker, date, share = ""] = line.split(",").map((x) => x.trim());
    const ts = /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ? Date.parse(`${date}T00:00:00Z`) : NaN;
    const sharePct = share === "" ? null : Number(share);
    // Date.parse takes 31 February for 3 March: the day must come back as it was written
    const real = Number.isFinite(ts) && new Date(ts).toISOString().startsWith(date);
    if (!ticker || !real || (sharePct !== null && !(sharePct > 0))) {
      bad.push(i + 1);
      return;
    }
    const symbol = `${ticker.toUpperCase().replace(/USDT$/, "")}USDT`;
    unlocks.set(symbol, [...(unlocks.get(symbol) ?? []), { day: ts / DAY_MS, sharePct }].sort((a, b) => a.day - b.day));
  });
  return { unlocks, bad };
}

/** The file of dated unlocks, read again whenever it changes; no file, no dates. */
export class UnlockFile {
  private read: { mtimeMs: number; unlocks: Map<string, DatedUnlock[]> } | null = null;

  constructor(private readonly path: string, private readonly log: Logger) {}

  of(symbol: string): readonly DatedUnlock[] {
    return this.load().get(symbol) ?? [];
  }

  private load(): Map<string, DatedUnlock[]> {
    const mtimeMs = statSync(this.path, { throwIfNoEntry: false })?.mtimeMs;
    if (mtimeMs === undefined) return new Map();
    if (this.read?.mtimeMs !== mtimeMs) {
      let parsed: ReturnType<typeof parseUnlocks> = { unlocks: this.read?.unlocks ?? new Map(), bad: [] };
      try {
        parsed = parseUnlocks(readFileSync(this.path, "utf8"));
      } catch (error) {
        this.log.warn("pumps: unlock dates unreadable", { error: String(error) });
      }
      if (parsed.bad.length > 0) this.log.warn("pumps: unlock dates skipped", { lines: parsed.bad });
      this.read = { mtimeMs, unlocks: parsed.unlocks };
    }
    return this.read.unlocks;
  }
}
