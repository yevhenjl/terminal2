import { expect, test, vi } from "vitest";
import { openDb } from "@/lib/db/open";
import { hintEvent } from "@/lib/hints/events";
import { HintJournal } from "@/lib/hints/journal";
import { makeHint } from "@/lib/hints/rules";

vi.mock("next/server", () => ({ connection: async () => {} }));
const journal = new HintJournal(openDb(":memory:"));
vi.mock("@/lib/server/runtime", () => ({ hintJournal: () => journal }));

const { POST } = await import("./route");
const post = (body: unknown) =>
  POST(new Request("http://localhost/api/hints", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
const h16 = makeHint({ ruleId: "H16", ts: 1000, symbol: "BTCUSDT", tf: "5m", payload: { reason: "ws", ageSec: 5 } });

test("stores a client Hint with ts, symbol, tf, ruleId, severity and payload, once however often it is sent", async () => {
  expect((await post({ hints: [h16] })).status).toBe(204);
  expect((await post({ hints: [h16] })).status).toBe(204);
  expect(journal.recent()).toEqual([
    { id: h16.id, ts: 1000, symbol: "BTCUSDT", tf: "5m", ruleId: "H16", severity: "critical", payload: { reason: "ws", ageSec: 5 } },
  ]);
});

test("refuses a malformed body, an unknown rule and a rule of the server", async () => {
  const before = journal.recent().length;
  expect((await post("not json")).status).toBe(400);
  expect((await post({ hints: [] })).status).toBe(400);
  expect((await post({ hints: [{ ...h16, id: "toString:1", ruleId: "toString" }] })).status).toBe(400);
  expect((await post({ hints: [{ ...h16, id: "H03:1", ruleId: "H03" }] })).status).toBe(400);
  expect((await post({ hints: [{ ...h16, id: "H16:z", symbol: "" }] })).status).toBe(400);
  // an id of another rule would keep that rule's real Hint out of the table
  expect((await post({ hints: [{ ...h16, id: "H03:b1:confirmed" }] })).status).toBe(400);
  expect((await post({ hints: [{ ...h16, id: "H16:big", payload: { reason: "x".repeat(1000) } }] })).status).toBe(400);
  expect(journal.recent()).toHaveLength(before);
});

test("a Hint of a symbol with a non-Latin name goes through, and does not take the others of its event with it", async () => {
  const other = makeHint({ ruleId: "H16", ts: 2000, symbol: "龙虾USDT", tf: "5m", payload: { reason: "ws" } });
  expect(hintEvent.parse({ ts: 2000, hints: [h16, other] }).hints).toHaveLength(2);
  expect((await post({ hints: [other] })).status).toBe(204);
  expect(journal.recent(1)[0].symbol).toBe("龙虾USDT");
});

test("the table tells when each rule last raised a Hint of a symbol, for the cooldowns after a restart", () => {
  const hints = [1000, 2000].map((ts) => makeHint({ ruleId: "H09", ts, symbol: "ETHUSDT", tf: "15m", payload: { oi: 2, price: 1 } }));
  const h14 = makeHint({ ruleId: "H14", ts: 1500, symbol: "ETHUSDT", payload: { crowd: "long" } });
  const own = new HintJournal(openDb(":memory:"));
  own.record([...hints, h14]);
  expect(own.lastRaised(0)).toEqual(expect.arrayContaining([
    { ruleId: "H09", symbol: "ETHUSDT", tf: "15m", ts: 2000 }, { ruleId: "H14", symbol: "ETHUSDT", ts: 1500 },
  ]));
  expect(own.lastRaised(1501)).toHaveLength(1);
});

test("rows older than 90 days are deleted, at most once an hour", () => {
  const own = new HintJournal(openDb(":memory:"));
  const day = 86_400_000;
  const add = (ts: number) => own.record([makeHint({ ruleId: "H09", ts, symbol: "ETHUSDT", tf: "15m", payload: { oi: 2, price: 1 } })]);
  const stored = () => own.recent().map((h) => h.ts);
  add(0);
  add(60_000);
  add(90 * day);
  expect(stored()).toEqual([90 * day, 60_000, 0]); // exactly 90 days old: kept
  add(90 * day + 60_001);
  expect(stored()).toHaveLength(4); // within the hour after the last deletion
  add(90 * day + 3_600_000);
  expect(stored()).toEqual([90 * day + 3_600_000, 90 * day + 60_001, 90 * day]);
});
