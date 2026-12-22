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

test("open(): the newest line of each Signal of a kind since a time, without the expired ones", () => {
  const journal = new SignalJournal(openDb(":memory:"));
  const b = (signalId: string, ts: number, state: string, event: "raised" | "state" = "state") =>
    entry({ signalId, ts, kind: "breakout15m", state, event, payload: { state } });
  journal.record([b("old", 1, "breaking", "raised"), b("a", 10, "preparing", "raised"), b("c", 11, "breaking", "raised")]);
  journal.record([b("a", 12, "breaking"), b("c", 13, "expired"), entry({ ts: 14 })]);
  expect(journal.open("breakout15m", 5).map((r) => [r.signalId, r.state])).toEqual([["a", "breaking"]]);
  expect(journal.open("breakout15m", 0).map((r) => r.signalId)).toEqual(["old", "a"]);
});

test("since(): every line of a kind since a time, oldest first", () => {
  const journal = new SignalJournal(openDb(":memory:"));
  journal.record([entry(), entry({ ts: 10 }), entry({ ts: 11, kind: "breakout15m" }), entry({ ts: 12, event: "state", state: "expired" })]);
  expect(journal.since("impulse5m", 10).map((r) => [r.ts, r.event, r.payload])).toEqual([[10, "raised", { m5Pct: 5.2 }], [12, "state", { m5Pct: 5.2 }]]);
});
