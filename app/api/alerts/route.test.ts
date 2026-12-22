import { expect, test, vi } from "vitest";
import { AlertStore } from "@/lib/alerts/store";
import { AlertWatcher } from "@/lib/alerts/watcher";
import { openDb } from "@/lib/db/open";

vi.mock("next/server", () => ({ connection: async () => {} }));
const store = new AlertStore(openDb(":memory:"));
const watcher = new AlertWatcher({ ws: { subscribe: () => () => {}, onReconnected: () => () => {} }, store: () => store, loadCandles: async () => [], now: () => 1000 });
vi.mock("@/lib/server/runtime", () => ({ alertWatcher: () => watcher }));

const { DELETE, GET, PATCH, POST } = await import("./route");
const request = (method: string, body?: unknown, query = "") =>
  new Request(`http://localhost/api/alerts${query}`, { method, ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }) });
const alert = { symbol: "BTCUSDT", price: 45_000, kind: "cross", trigger: "tick", repeat: false };
const list = async () => (await (await GET()).json()).alerts;

test("create, read, change, report as fired, delete", async () => {
  const created = await POST(request("POST", { ...alert, note: "хай" }));
  expect(created.status).toBe(201);
  const { alert: made } = await created.json();
  expect(made).toEqual({ ...alert, note: "хай", id: expect.any(String), createdTs: 1000, active: true });
  expect(await list()).toEqual([made]);
  const changed = await PATCH(request("PATCH", { id: made.id, seen: 45_500, price: 46_000, trigger: "close", tf: "15m" }));
  expect((await changed.json()).alert).toEqual({ ...made, price: 46_000, trigger: "close", tf: "15m" });
  await PATCH(request("PATCH", { id: made.id, trigger: "tick" }));
  const fired = await PATCH(request("PATCH", { id: made.id, fired: { after: 0, level: 46_000, side: "long", price: 46_001 } }));
  expect((await fired.json()).alert).toMatchObject({ active: false, firedTs: 1000 });
  expect(await list()).toHaveLength(1); // over, but not forgotten
  expect((await DELETE(request("DELETE", undefined, `?id=${made.id}`))).status).toBe(204);
  expect(await list()).toEqual([]);
});

test("refuses what cannot be an alert, and an unknown id", async () => {
  for (const body of ["not json", {}, { ...alert, symbol: "btc usdt" }, { ...alert, price: 0 }, { ...alert, price: null }, { ...alert, kind: "above" }, { ...alert, trigger: "close" }]) {
    expect((await POST(request("POST", body))).status).toBe(400);
  }
  expect((await POST(request("POST", { ...alert, symbol: "龙虾USDT" }))).status).toBe(201);
  const [{ id }] = await list();
  expect((await PATCH(request("PATCH", { id, price: -1 }))).status).toBe(400);
  expect((await PATCH(request("PATCH", { id, trigger: "close" }))).status).toBe(400);
  expect((await PATCH(request("PATCH", { id, fired: { side: "long" } }))).status).toBe(400);
  expect((await PATCH(request("PATCH", { price: 1 }))).status).toBe(400);
  expect((await PATCH(request("PATCH", { id: "none", price: 1 }))).status).toBe(404);
  expect((await DELETE(request("DELETE", undefined, "?id=none"))).status).toBe(404);
  expect((await DELETE(request("DELETE"))).status).toBe(400);
});
