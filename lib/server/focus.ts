import { z } from "zod";
import { DEFAULTS } from "@/config/defaults";
import { symbolSchema } from "@/lib/exchange/symbol";

const CFG = DEFAULTS.focus;

/** Body of `POST /api/focus`: the symbols on the page's charts, and which page (tab) sent them. */
export const focusBody = z.object({
  symbols: z.array(symbolSchema).max(CFG.maxSymbols),
  // One page's report replaces its own previous one, never another tab's
  clientId: z.string().min(1).max(64).optional(),
});

export type FocusReport = z.infer<typeof focusBody>;

const DEFAULT_CLIENT = "default";

/**
 * Focus (PRD §3, GLOSSARY): the symbols the trader has open on charts. Each page reports its own set; a set the
 * page has not repeated within `focus.ttlSec` is forgotten, so a closed tab stops costing data after a minute.
 */
export class FocusStore {
  private readonly reports = new Map<string, { symbols: string[]; at: number }>();

  constructor(private readonly ttlMs = CFG.ttlSec * 1000) {}

  report({ symbols, clientId = DEFAULT_CLIENT }: FocusReport, nowMs: number): void {
    this.reports.delete(clientId); // re-inserted last: the map stays in report order, oldest first
    this.reports.set(clientId, { symbols: [...new Set(symbols)], at: nowMs });
    for (const oldest of this.reports.keys()) {
      if (this.reports.size <= CFG.maxClients) break;
      this.reports.delete(oldest);
    }
  }

  /** Focus as of `nowMs`: every symbol of a report that is still fresh, in report order, without repeats. */
  symbols(nowMs: number): string[] {
    const out = new Set<string>();
    for (const [clientId, { symbols, at }] of this.reports) {
      if (nowMs - at >= this.ttlMs) {
        this.reports.delete(clientId);
        continue;
      }
      for (const s of symbols) out.add(s);
    }
    return [...out];
  }
}

/**
 * The symbols that get the expensive data (PRD §10.1): Focus first, as it is always evaluated as a Candidate (only
 * listed symbols), then the Candidates; no repeats.
 */
export function evaluatedSymbols(focus: readonly string[], candidates: readonly string[], isListed: (symbol: string) => boolean): string[] {
  return [...new Set([...focus.filter(isListed), ...candidates])];
}
