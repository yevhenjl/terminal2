import { expect, test } from "vitest";
import { openDb } from "@/lib/db/open";
import { ReversalJournal, type ReversalEntry } from "./journal";

const line = (reversalId: string, ts: number, state: ReversalEntry["state"]): ReversalEntry =>
  ({ reversalId, ts, symbol: "XUSDT", side: "short", state, e: 71.5, payload: { state } });

test("one line per change; the newest of each Setup since a time, oldest first", () => {
  const journal = new ReversalJournal(openDb(":memory:"));
  journal.record([]);
  journal.record([line("a", 1, "trendAlive"), line("b", 2, "trendAlive")]);
  journal.record([line("a", 3, "exhaustion")]);
  journal.record([line("a", 4, "trigger")]);
  expect(journal.latest(0)).toEqual([line("b", 2, "trendAlive"), line("a", 4, "trigger")]);
  expect(journal.latest(3).map((l) => l.reversalId)).toEqual(["a"]);
});
