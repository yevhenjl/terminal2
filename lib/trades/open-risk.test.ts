import { expect, test } from "vitest";
import { openPlans, riskText, totalRisk, type OpenPlan } from "./open-risk";
import type { JournalTrade } from "./trade";

const trade = (over: Partial<JournalTrade> = {}): JournalTrade => ({
  id: "a", symbol: "XUSDT", side: "long", kind: "market", state: "open", createdTs: 0, entry: 100, sl: 99, tp: [102, 103, 104],
  costs: { feeBps: 10, spreadBps: null, slippageBps: 3 }, atr1m: 0.5, riskUsdt: 20, filledTs: 0, closedTs: null, exits: [], seenTo: 0,
  context: { book: null, server: null }, peers: [], control: null, ...over,
});
const plan = (side: OpenPlan["side"], beta: number | null, riskUsdt = 10): OpenPlan => ({ side, beta, riskUsdt });

test("what a stop still loses: a plan that goes on or waits for its limit, not one that is over or past TP1", () => {
  const list = [
    trade(), trade({ id: "b", symbol: "YUSDT", side: "short", state: "waiting", filledTs: null }), trade({ id: "c", state: "closed" }), trade({ id: "d", state: "missed" }),
    // half of it is closed and the stop stands at break-even
    trade({ id: "e", exits: [{ share: 0.5, price: 102, ts: 1, why: "tp" }] }),
  ];
  expect(openPlans(list, { XUSDT: 1.3 }, 10)).toEqual([{ side: "long", riskUsdt: 20, beta: 1.3 }, { side: "short", riskUsdt: 20, beta: null }]);
});

test("a record from before the risk was kept counts with the risk of the settings", () => {
  expect(openPlans([trade({ riskUsdt: undefined })], {}, 15)).toEqual([{ side: "long", riskUsdt: 15, beta: null }]);
});

test("all stops at once as a share of the deposit: 6% and 20% are the borders", () => {
  const of = (...risks: number[]) => totalRisk(risks.map((r) => plan("long", null, r)), 1000);
  expect(of(20, 40)).toEqual({ level: "ok", usdt: 60, share: 0.06, plans: 2, up: 0, down: 0, unknown: 2 });
  expect(of(20, 40.1).level).toBe("warn");
  expect(of(200).level).toBe("warn");
  expect(of(200.1).level).toBe("bad");
  expect(of()).toEqual({ level: "ok", usdt: 0, share: 0, plans: 0, up: 0, down: 0, unknown: 0 });
});

test("without a deposit the share is unknown, and never fine", () => {
  expect(totalRisk([plan("long", 1)], 0)).toMatchObject({ level: "warn", usdt: 10, share: null });
});

test("bets on BTC: from a beta of 0.5, a short is one on its fall", () => {
  const list = [plan("long", 0.5), plan("long", 1.8), plan("short", 0.9), plan("long", 0.49), plan("long", null), plan("short", -0.7)];
  expect(totalRisk(list, 0)).toMatchObject({ plans: 6, up: 3, down: 1, unknown: 1 }); // a short of a coin that goes against BTC is a bet on its rise
});

test("the text: the loss, the share, how many plans and how many of them go one way with BTC", () => {
  const text = (list: OpenPlan[], deposit = 200) => riskText(totalRisk(list, deposit));
  const longs = (n: number) => Array.from({ length: n }, () => plan("long", 1));
  expect(text([...longs(4), plan("short", 0.1)])).toBe("−50 USDT, 25% депозита (5 планов, 4 за рост BTC)");
  expect(text([...longs(2), plan("short", 1)])).toBe("−30 USDT, 15% депозита (3 плана, 2 за рост BTC, 1 за падение)");
  expect(text([plan("short", 1), plan("short", 1)])).toBe("−20 USDT, 10% депозита (2 плана, 2 за падение BTC)");
  expect(text([...longs(2), plan("long", null)])).toBe("−30 USDT, 15% депозита (3 плана, 2 за рост BTC, у 1 связь с BTC неизвестна)");
  // one bet each way is no crowd
  expect(text([plan("long", 1), plan("short", 1)])).toBe("−20 USDT, 10% депозита (2 плана)");
  expect(text(longs(1), 0)).toBe("−10 USDT, депозит не задан (1 план)");
  expect(text([plan("long", null, 2.5)], 1000)).toBe("−2.5 USDT, 0.3% депозита (1 план)");
  // past a border it does not read as the border itself
  expect(text([plan("long", null, 12.5), plan("long", null, 28.3)])).toContain("−40.8 USDT, 20.4% депозита");
  expect(text(longs(21), 1000)).toContain("(21 план,");
  expect(text(longs(12), 1000)).toContain("(12 планов,");
});
