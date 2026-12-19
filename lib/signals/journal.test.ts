import { expect, test } from "vitest";
import { openDb } from "@/lib/db/open";
import { SignalJournal, type JournalEntry } from "./journal";

const entry = (over: Partial<JournalEntry> = {}): JournalEntry => ({
  signalId: "impulse5m-SOLUSDT-long-1", ts: 1, symbol: "SOLUSDT", kind: "impulse5m", side: "long",
  event: "raised", state: "active", payload: { m5Pct: 5.2 }, ...over,
});

test("the migration creates `signals`; entries are appended and read back newest first", () => {
  const journal = new SignalJournal(openDb(":memory:"));
  journal.record([entry(), entry({ ts: 2, event: "state", state: "tail" })]);
  journal.record([entry({ ts: 3, symbol: "BTCUSDT", signalId: "b" })]);
  expect(journal.recent().map((r) => [r.ts, r.event, r.state])).toEqual([[3, "raised", "active"], [2, "state", "tail"], [1, "raised", "active"]]);
  expect(journal.recent(10, "SOLUSDT")).toHaveLength(2);
  expect(journal.recent(1)[0]).toMatchObject({ signalId: "b", kind: "impulse5m", side: "long", payload: { m5Pct: 5.2 } });
});

test("an empty batch writes nothing", () => {
  const journal = new SignalJournal(openDb(":memory:"));
  journal.record([]);
  expect(journal.recent()).toEqual([]);
});
