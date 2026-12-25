import { expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({ signalHistories: vi.fn() }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/server/runtime", () => ({ backtestRunner: () => h }));

import { GET } from "./route";

const get = (query: string) => GET(new Request(`http://localhost/api/backtest/signals${query}`));

test("the history of the Signals for the fee and the kind of Impulse asked for", async () => {
  const value = { impulse5m: { n: 300, avgR: -0.15, seR: 0.02, coins: 30, from: 1, to: 2 }, breakout15m: null };
  h.signalHistories.mockReturnValue(value);
  const res = await get("?feeBps=4.5&impulseMode=volatility");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual(value);
  expect(h.signalHistories).toHaveBeenCalledWith({ takerFeeBps: 4.5, impulseMode: "volatility" });
  for (const query of ["", "?feeBps=&impulseMode=move", "?feeBps=x&impulseMode=move", "?feeBps=5&impulseMode=other"]) expect((await get(query)).status).toBe(400);
});
