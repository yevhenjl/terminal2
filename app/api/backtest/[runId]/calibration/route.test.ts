import { expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import { backtestRequest } from "@/lib/backtest/params";
import { openDb } from "@/lib/db/open";
import { SettingsStore } from "@/lib/settings/store";

const h = vi.hoisted(() => ({ report: vi.fn(), store: null as unknown }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/server/runtime", () => ({ backtestRunner: () => ({ report: h.report }) }));
vi.mock("@/lib/server/settings-store", () => ({ settingsStore: () => h.store }));

import { POST } from "./route";

test("a confirmed calibration changes the settings; one that failed leaves them alone", async () => {
  const store = new SettingsStore(openDb(":memory:"));
  h.store = store;
  const before = store.get();
  const params = backtestRequest.parse({ symbols: ["AUSDT"], from: 1e12, to: 1.004e12, events: ["ratingTop"], calibrate: true });
  const weights = { ...before.srWeights, eff: 0, vol: 30 };
  const report = (passed: boolean) => ({
    runId: "r1", status: "done", params, rating: {
      passed, weights, directionMode: "meanReversion", scale: [{ decile: 10, from: 60, to: 90 }],
      deciles: [{ decile: 10, n: 300, hitRate: 0.7, expectancyR: 0.1, seR: 0.01, grossR: 0.4, grossSeR: 0.01, from: 50, to: 80 }],
    },
  });
  const post = (body: unknown = { of: "rating" }) => POST(new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ runId: "r1" }) });

  expect((await post({})).status).toBe(400);
  expect((await post({ of: "everything" })).status).toBe(400);
  h.report.mockReturnValue(null);
  expect((await post()).status).toBe(404);
  h.report.mockReturnValue(report(false));
  const refused = await post();
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({ error: "Подобранные веса не прошли проверку" });
  expect(store.get()).toEqual(before);

  h.report.mockReturnValue(report(true));
  const applied = await post();
  expect(applied.status).toBe(200);
  expect(await applied.json()).toEqual(store.get());
  expect(store.get()).toMatchObject({ srWeights: weights, directionMode: "meanReversion", srCalibration: { runId: "r1", deciles: [{ decile: 10, from: 60, to: 90, expectancyR: 0.1 }] } });

  // the weights of E of the same run are another matter
  expect((await post({ of: "reversal" })).status).toBe(409);
  const { reversal: { weights: ofE } } = DEFAULTS;
  h.report.mockReturnValue({ ...report(false), reversal: { calibration: { passed: true, weights: { ...ofE, candle: 50 } } } });
  expect((await post({ of: "reversal" })).status).toBe(200);
  expect(store.get()).toMatchObject({ srWeights: weights, reversalWeights: { runId: "r1", weights: { ...ofE, candle: 50 } } });
});
