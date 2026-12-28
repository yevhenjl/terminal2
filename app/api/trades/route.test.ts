import { expect, test, vi } from "vitest";
import { openDb } from "@/lib/db/open";
import { TradeJournal } from "@/lib/trades/journal";
import { TradeStore } from "@/lib/trades/store";

vi.mock("next/server", () => ({ connection: async () => {} }));
const store = new TradeStore(openDb(":memory:"));
const journal = new TradeJournal({ store: () => store, loadMinutes: async () => [], peers: () => [], context: () => null, now: () => 1000 });
vi.mock("@/lib/server/runtime", () => ({ tradeJournal: () => journal, screenerEngine: () => ({ betas: () => ({ BTCUSDT: 1, XUSDT: 0.3 }) }) }));
vi.mock("@/lib/server/settings-store", () => ({ settingsStore: () => ({ get: () => ({ riskUsdt: 10, depositUsdt: 500 }) }) }));

const { DELETE, GET, POST } = await import("./route");
const post = (body: unknown) => POST(new Request("http://localhost/api/trades", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
const get = (query = "") => GET(new Request(`http://localhost/api/trades${query}`));
const plan = {
  symbol: "BTCUSDT", side: "long", entry: 100, sl: 99, tp: [102, 102, 102], exit: "single", costs: { feeBps: 10, spreadBps: null, slippageBps: 3 }, atr1m: null,
  book: { source: "bybit", spreadBps: 1.5, imbalance: [{ pct: 0.5, value: 0.2 }], walls: [{ side: "bid", price: 99.5, usdt: 250_000, distPct: 0.5, ageSec: 40, confirmed: true, pulls: 2 }] },
};

test("record, read with the summary, remove", async () => {
  expect((await post(plan)).status).toBe(409); // no price yet
  journal.onPrices([{ symbol: "BTCUSDT", last: 100, ts: 1000 }]);
  const made = await post(plan);
  expect(made.status).toBe(201);
  const { trade } = await made.json();
  expect(trade).toMatchObject({ state: "open", context: { book: plan.book, server: null } });
  const answer = await (await get()).json();
  expect(answer).toMatchObject({ trades: [{ id: trade.id }], summary: { n: 0, open: 1 }, open: [{ side: "long", riskUsdt: 10, beta: 1 }], depositUsdt: 500 });
  const remove = (id: string) => DELETE(new Request(`http://localhost/api/trades?id=${id}`, { method: "DELETE" }));
  expect((await remove(trade.id)).status).toBe(204);
  expect((await remove(trade.id)).status).toBe(404);
});

test("the open plans alone, with the risk each was recorded with, and the beta of the coin asked for", async () => {
  const { trade } = await (await post({ ...plan, riskUsdt: 25 })).json();
  expect(trade.riskUsdt).toBe(25);
  expect(await (await get("?open=1&symbol=XUSDT")).json()).toEqual({ open: [{ side: "long", riskUsdt: 25, beta: 1 }], beta: 0.3 });
  expect(await (await get("?open=1&symbol=YUSDT")).json()).toMatchObject({ beta: null });
  expect((await post({ ...plan, riskUsdt: 0 })).status).toBe(400);
  journal.remove(trade.id);
});

test("refuses what cannot be a trade", async () => {
  for (const body of ["not json", {}, { ...plan, sl: 101 }, { ...plan, tp: [99.5, 102, 102] }, { ...plan, tp: [102, 101, 103] }, { ...plan, entry: 0 }, { ...plan, symbol: "btc usdt" }]) {
    expect((await post(body)).status).toBe(400);
  }
});
