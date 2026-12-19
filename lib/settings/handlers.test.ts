import { expect, test } from "vitest";
import { openDb } from "@/lib/db/open";
import { getSettings, putSettings } from "./handlers";
import { SettingsStore } from "./store";

const store = () => new SettingsStore(openDb(":memory:"));
const put = (body: string) => new Request("http://x/api/settings", { method: "PUT", body });

test("GET returns the full settings object", async () => {
  const res = getSettings(store());
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toMatchObject({ defaultTf: "5m", lastSymbol: "BTCUSDT", riskUsdt: 10 });
});

test("PUT stores the given keys and answers with the merged settings, which GET then serves", async () => {
  const s = store();
  const res = await putSettings(s, put(JSON.stringify({ defaultTf: "15m", lastSymbol: "ETHUSDT" })));
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ defaultTf: "15m", lastSymbol: "ETHUSDT", layout: "1x1" });
  expect(await getSettings(s).json()).toMatchObject({ defaultTf: "15m", lastSymbol: "ETHUSDT" });
});

test("PUT with an invalid value answers 400 with the reasons and stores nothing", async () => {
  const s = store();
  const res = await putSettings(s, put(JSON.stringify({ riskUsdt: 30, defaultTf: "2h" })));
  expect(res.status).toBe(400);
  expect((await res.json()).issues[0]).toContain("defaultTf");
  expect(s.get().riskUsdt).toBe(10);
});

test.each([["not json"], ["[1,2]"], ["null"], ['"text"']])("PUT with a body that is not a JSON object (%s) answers 400", async (body) => {
  expect((await putSettings(store(), put(body))).status).toBe(400);
});

test("favorites: order is stored as sent, a symbol listed twice is refused", async () => {
  const s = store();
  expect((await putSettings(s, put(JSON.stringify({ favorites: ["SOLUSDT", "BTCUSDT"] })))).status).toBe(200);
  expect(s.get().favorites).toEqual(["SOLUSDT", "BTCUSDT"]);
  expect((await putSettings(s, put(JSON.stringify({ favorites: ["SOLUSDT", "SOLUSDT"] })))).status).toBe(400);
  expect(s.get().favorites).toEqual(["SOLUSDT", "BTCUSDT"]);
});
