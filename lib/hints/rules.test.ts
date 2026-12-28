import { expect, test } from "vitest";
import { HintEngine } from "./engine";
import { above, CLIENT_RULES, HINT_CATALOG, HINT_RULE_IDS, hintRuleSettings, SERVER_RULES, type ClientHintContext, type HintRule, type ServerHintContext } from "./rules";
import { hintText } from "./texts";

/** A chart with fresh data and nothing in its book. */
const CALM: ClientHintContext = { nowMs: 0, chart: null, nextFundingAt: null, dataAgeMs: 0, bookLostMs: null, walls: [], pulledWalls: [], repeatedWalls: [], imbalance: null, spread: null, chopThreshold: 61.8 };
const AT = { symbol: "BTCUSDT", tf: "5m" as const };
/** A rule on one number, over 10, with a cooldown. */
const rule = (cooldownSec: number): HintRule<{ x: number }> => ({
  id: "H16", severity: "critical", cooldownSec, scope: "client", evaluate: ({ x, active }) => (above(x, 10, active) ? { x } : null),
});

test("every text fits 80 characters, with small and large numbers; a tiny price keeps its digits", () => {
  const payloads = [
    { level: 0.00000123, dist: 0.1234, rvol: 1.84, pct: -12.345, reason: "ws", liquidated: "long", usdt: 100_000, crowd: "long", wall: "bid", price: 0.00000123, side: "long", bps: 0.05, x: 3, min: 1, tf: "4h", from: 0.00000123, to: 0.00000125, s: 6, band: "lower", move: "down", e: 60, entry: 0.00000123, sl: 0.00000122, tp1: 0.00000125, rr: -0.1234 },
    { level: 123456.78, dist: 0.3, rvol: "—", pct: 104.04, reason: "book", liquidated: "short", usdt: 123_456_789, crowd: "short", wall: "ask", price: 123456.785, side: "short", bps: 123.456, x: 123.45, min: 3, tf: "1w", from: 123456.7, to: 123999.9, s: 10, band: "upper", move: "up", e: 100, entry: 123456.78, sl: 123999.99, tp1: 122222.22, rr: 12.34 },
  ];
  for (const id of HINT_RULE_IDS) for (const p of payloads) expect(hintText(id, p).length).toBeLessThanOrEqual(80);
  for (const side of ["long", "short"]) for (const level of ["PH", "zone"]) expect(hintText("H22", { ...payloads[1], side, level }).length).toBeLessThanOrEqual(80);
  for (const p of payloads) for (const level of ["PH", "zone"]) for (const beyond of [0, 12.3]) {
    expect(hintText("H28", { ...p, symbol: "1000FLOKIUSDT", level, tf: "4h", beyond }).length).toBeLessThanOrEqual(80);
  }
  expect(hintText("H33", { symbol: "MEUSDT", side: "long", pct: 10.23 })).toBe("MEUSDT: +10.2% за час");
  expect(hintText("H33", { symbol: "CATIUSDT", side: "short", pct: -10.8 })).toBe("CATIUSDT: -10.8% за час");
  expect(hintText("H34", { symbol: "SOLUSDT", side: "long", pct: -2.64, take: 68.9 })).toBe("SOLUSDT -2.6% за минуту с BTC: вход сейчас, тейк 68.9, 10 мин");
  expect(hintText("H34", { symbol: "1000000MOGUSDT", side: "long", pct: -12.64, take: 0.0001234 }).length).toBeLessThanOrEqual(80);
  expect(hintText("H01", payloads[0])).toBe("Внимание! Возможен пробой вверх (0.00000123, 0.12%)");
  expect(hintText("H03", payloads[1])).toBe("Пробой подтверждён объёмом ×—");
  expect(hintText("H05", payloads[1])).toBe("Импульс +104% за 5 мин, риск отката");
});

test("rule defaults: on, every severity; H03, H05 and H27 are silent (their Signal or alert sounds), H08, H33 and info rules too", () => {
  expect(hintRuleSettings({}, "H01")).toEqual({ enabled: true, sound: true, minSeverity: "info" });
  expect(HINT_RULE_IDS.filter((id) => !hintRuleSettings({}, id).sound)).toEqual(["H03", "H05", "H06", "H08", "H09", "H12", "H13", "H14", "H15", "H17", "H18", "H21", "H26", "H27", "H30", "H31", "H32", "H33"]);
  const mine = { enabled: false, sound: false, minSeverity: "critical" as const };
  expect(hintRuleSettings({ H01: mine }, "H01")).toBe(mine);
  expect(HINT_CATALOG.H16.scope).toBe("client");
});

test("critical is what must not be missed; H03 and H05 have shown no profit on history and are not", () => {
  expect(HINT_RULE_IDS.filter((id) => HINT_CATALOG[id].severity === "critical")).toEqual(["H11", "H16", "H24", "H27"]);
});

test("a Hint repeats no sooner than its cooldown: while the condition holds, and when it comes back", () => {
  const engine = new HintEngine([rule(60)]);
  const ids = (x: number, sec: number) => engine.step(AT, { x }, sec * 1000).raised.map((h) => h.ts / 1000);
  expect(ids(11, 0)).toEqual([0]);
  expect(ids(11, 30)).toEqual([]);
  expect(ids(1, 31)).toEqual([]); // gone
  expect(ids(11, 40)).toEqual([]); // back within the cooldown
  expect(ids(11, 59.9)).toEqual([]);
  expect(ids(11, 60)).toEqual([60]);
  // another symbol, and another timeframe, have a cooldown of their own
  expect(engine.step({ symbol: "ETHUSDT", tf: "5m" }, { x: 11 }, 61_000).raised).toHaveLength(1);
  expect(engine.step({ symbol: "BTCUSDT", tf: "15m" }, { x: 11 }, 61_000).raised).toHaveLength(1);
});

test("a repeat ends the Hint before it, so no critical card is left behind when the condition is over", () => {
  const engine = new HintEngine([rule(60)]);
  const first = engine.step(AT, { x: 11 }, 0).raised;
  const repeat = engine.step(AT, { x: 11 }, 60_000);
  expect(repeat.ended).toEqual(first);
  expect(engine.step(AT, { x: 1 }, 61_000).ended).toEqual(repeat.raised);
});

test("a Hint's time is whole milliseconds, whatever the clock offset", () => {
  expect(new HintEngine([rule(0)]).step(AT, { x: 11 }, 1000.5).raised[0]).toMatchObject({ ts: 1001, id: "H16:BTCUSDT:5m:1001" });
});

test("without a cooldown a Hint comes once each time its condition appears", () => {
  const engine = new HintEngine([rule(0)]);
  const raised = [11, 12, 13, 1, 11, 11].map((x, i) => engine.step(AT, { x }, i * 1000).raised.length);
  expect(raised).toEqual([1, 0, 0, 0, 1, 0]);
});

test("hysteresis: a condition that holds lets go only 15% below the threshold", () => {
  const engine = new HintEngine([rule(0)]);
  const step = (x: number, i: number) => engine.step(AT, { x }, i * 1000);
  expect(step(9, 0).raised).toHaveLength(0);
  expect(step(10.1, 1).raised).toHaveLength(1);
  expect(step(9, 2)).toEqual({ raised: [], ended: [] }); // above 8.5: still on, so no flicker
  expect(step(10.1, 3).raised).toHaveLength(0);
  expect(step(8.4, 4).ended).toHaveLength(1);
});

test("a rule that is switched off ends its Hint; `release` ends them all and keeps the cooldown", () => {
  const engine = new HintEngine([rule(60)]);
  const [hint] = engine.step(AT, { x: 11 }, 0).raised;
  expect(engine.step(AT, { x: 11 }, 1000, () => false).ended).toEqual([hint]);
  expect(engine.step(AT, { x: 11 }, 60_000).raised).toHaveLength(1);
  expect(engine.release()).toHaveLength(1);
  expect(engine.release()).toEqual([]);
  expect(engine.step(AT, { x: 11 }, 70_000).raised).toEqual([]);
});

test("H16: data older than 5 s, or a book out of sync for more than 2 s; a book that is loading or hidden is fine", () => {
  const h16 = CLIENT_RULES.find((r) => r.id === "H16")!;
  const at = (dataAgeMs: number, bookLostMs: number | null, active = false) => h16.evaluate({ ...CALM, dataAgeMs, bookLostMs, active, held: active ? {} : null });
  expect(at(5000, null)).toBeNull();
  expect(at(5001, null)).toEqual({ reason: "ws", ageSec: 5 });
  expect(at(4500, null, true)).toEqual({ reason: "ws", ageSec: 4 });
  expect(at(100, 2000)).toBeNull();
  expect(at(100, 2001)).toEqual({ reason: "book", ageSec: 2 });
  expect(at(100, null, true)).toBeNull();
});

/** One server rule on its own, once a second; `raised` / `ended` / `on` / `off` after each step. */
function serverRule(id: string) {
  const engine = new HintEngine(SERVER_RULES.filter((r) => r.id === id));
  const quiet: ServerHintContext = {
    oiChg15mPct: null, priceChg15mPct: null, liquidations: { long: 0, short: 0 }, cascadeUsdt: null,
    funding8hPct: null, longShortRatio: null, btcChg5mPct: null, beta: null,
  };
  return (ctx: Partial<ServerHintContext>, sec: number) => {
    const { raised, ended } = engine.step({ symbol: "SOLUSDT" }, { ...quiet, ...ctx }, sec * 1000);
    return { hint: raised[0], raised: raised.length, ended: ended.length };
  };
}
const NOTHING = { hint: undefined, raised: 0, ended: 0 };

test("H09: OI +2% with the price +0.5% over 15 minutes; lets go 15% below; repeats after 15 minutes", () => {
  const step = serverRule("H09");
  expect(step({ oiChg15mPct: 1.99, priceChg15mPct: 0.5 }, 0)).toEqual(NOTHING);
  expect(step({ oiChg15mPct: 2, priceChg15mPct: 0.49 }, 1)).toEqual(NOTHING);
  expect(step({ oiChg15mPct: 3, priceChg15mPct: -2 }, 2)).toEqual(NOTHING); // new shorts: the price does not follow the OI
  expect(step({ oiChg15mPct: 3 }, 3)).toEqual(NOTHING);
  const { hint } = step({ oiChg15mPct: 2, priceChg15mPct: 0.5 }, 4);
  expect(hint).toMatchObject({
    ruleId: "H09", severity: "info", tf: "15m", text: "OI растёт вместе с ценой, движение поддержано", payload: { side: "long", oi: 2, price: 0.5 },
  });
  expect(step({ oiChg15mPct: 1.71, priceChg15mPct: 0.43 }, 5)).toEqual(NOTHING); // holds
  expect(step({ oiChg15mPct: 1.69, priceChg15mPct: 0.5 }, 6).ended).toBe(1);
  expect(step({ oiChg15mPct: 5, priceChg15mPct: 5 }, 903)).toEqual(NOTHING); // the cooldown goes on
  expect(step({ oiChg15mPct: 5, priceChg15mPct: 5 }, 904).raised).toBe(1);
});

test("H10: the price +0.5% while OI falls by 1.5%; lets go 15% below; repeats after 15 minutes", () => {
  const step = serverRule("H10");
  expect(step({ oiChg15mPct: -1.49, priceChg15mPct: 1 }, 0)).toEqual(NOTHING);
  expect(step({ oiChg15mPct: -3, priceChg15mPct: 0.49 }, 1)).toEqual(NOTHING);
  expect(step({ oiChg15mPct: 3, priceChg15mPct: 1 }, 2)).toEqual(NOTHING);
  expect(step({ oiChg15mPct: -1.5, priceChg15mPct: 0.5 }, 3).hint).toMatchObject({
    ruleId: "H10", severity: "warning", tf: "15m", text: "Рост на закрытии шортов (сквиз), импульс может угаснуть", payload: { oi: -1.5, price: 0.5 },
  });
  expect(step({ oiChg15mPct: -1.28, priceChg15mPct: 0.43 }, 4)).toEqual(NOTHING);
  expect(step({ oiChg15mPct: -1.27, priceChg15mPct: 0.5 }, 5).ended).toBe(1);
  expect(step({ oiChg15mPct: -2, priceChg15mPct: 1 }, 902)).toEqual(NOTHING);
  expect(step({ oiChg15mPct: -2, priceChg15mPct: 1 }, 903).raised).toBe(1);
});

test("H11: one side liquidated for `liq.cascade` in a minute; the sides are not added up; repeats after 3 minutes", () => {
  const step = serverRule("H11");
  const cascadeUsdt = 200_000;
  expect(step({ cascadeUsdt, liquidations: { long: 199_999, short: 150_000 } }, 0)).toEqual(NOTHING);
  expect(step({ cascadeUsdt: null, liquidations: { long: 9e9, short: 0 } }, 1)).toEqual(NOTHING); // turnover unknown
  const { hint } = step({ cascadeUsdt, liquidations: { long: 200_000, short: 10 } }, 2);
  expect(hint).toMatchObject({ ruleId: "H11", severity: "critical", tf: "1m", text: "Каскад ликвидаций лонгов: 200K за минуту" });
  expect(hint!.payload).toEqual({ liquidated: "long", usdt: 200_000, threshold: 200_000 }); // no `side`: the marker is no arrow up
  expect(step({ cascadeUsdt, liquidations: { long: 170_000, short: 0 } }, 3)).toEqual(NOTHING);
  expect(step({ cascadeUsdt, liquidations: { long: 169_999, short: 0 } }, 4).ended).toBe(1);
  expect(step({ cascadeUsdt, liquidations: { long: 0, short: 1_250_000 } }, 181)).toEqual(NOTHING);
  expect(step({ cascadeUsdt, liquidations: { long: 0, short: 1_250_000 } }, 182).hint!.text).toBe("Каскад ликвидаций шортов: 1.3M за минуту");
});

test("H14: funding per 8 h from 0.05% or to −0.03%, or 2.5 longs per short; no timeframe; repeats after an hour", () => {
  const payloadOf = (ctx: Partial<ServerHintContext>) => serverRule("H14")(ctx, 0).hint?.payload;
  expect(payloadOf({ funding8hPct: 0.0499, longShortRatio: 2.49 })).toBeUndefined();
  expect(payloadOf({ funding8hPct: -0.0299 })).toBeUndefined();
  expect(payloadOf({ funding8hPct: 0.05 })).toEqual({ crowd: "long", reason: "funding", funding8h: 0.05 });
  expect(payloadOf({ funding8hPct: -0.03, longShortRatio: 3 })).toEqual({ crowd: "short", reason: "funding", funding8h: -0.03, ratio: 3 });
  expect(payloadOf({ longShortRatio: 2.5 })).toEqual({ crowd: "long", reason: "ratio", ratio: 2.5 });

  const step = serverRule("H14");
  const { hint } = step({ funding8hPct: -0.03 }, 0);
  expect(hint).toMatchObject({ severity: "info", text: "Толпа в шортах, риск выноса" });
  expect(hint).not.toHaveProperty("tf");
  expect(step({ funding8hPct: -0.026 }, 1)).toEqual(NOTHING);
  expect(step({ funding8hPct: -0.025 }, 2).ended).toBe(1);
  expect(step({ funding8hPct: 0.06 }, 3599)).toEqual(NOTHING);
  expect(step({ funding8hPct: 0.06 }, 3600).hint!.text).toBe("Толпа в лонгах, риск выноса");
  expect(step({ funding8hPct: 0.043 }, 3601)).toEqual(NOTHING);
  expect(step({ funding8hPct: 0.042 }, 3602).ended).toBe(1);
  const ratio = serverRule("H14");
  ratio({ longShortRatio: 2.5 }, 0);
  expect(ratio({ longShortRatio: 2.13 }, 1)).toEqual(NOTHING);
  expect(ratio({ longShortRatio: 2.12 }, 2).ended).toBe(1);
});

test("H20: BTC ±1% in 5 minutes for a symbol with β above 1 (BTC itself has 1); repeats after 5 minutes", () => {
  const step = serverRule("H20");
  expect(step({ btcChg5mPct: 0.99, beta: 1.5 }, 0)).toEqual(NOTHING);
  expect(step({ btcChg5mPct: 1, beta: 1 }, 1)).toEqual(NOTHING);
  expect(step({ btcChg5mPct: 1 }, 2)).toEqual(NOTHING);
  expect(step({ btcChg5mPct: -1, beta: 1.01 }, 3).hint).toMatchObject({
    severity: "warning", tf: "5m", text: "BTC двигается -1%, монета усилит движение", payload: { side: "short", pct: -1, beta: 1.01 },
  });
  expect(step({ btcChg5mPct: -0.86, beta: 0.9 }, 4)).toEqual(NOTHING);
  expect(step({ btcChg5mPct: -0.84, beta: 1.5 }, 5).ended).toBe(1);
  expect(step({ btcChg5mPct: 1.24, beta: 1.5 }, 302)).toEqual(NOTHING);
  expect(step({ btcChg5mPct: 1.24, beta: 1.5 }, 303).hint!.text).toBe("BTC двигается +1.2%, монета усилит движение");
});

/** One client rule on its own, like `serverRule`. */
function clientRule(id: string) {
  const engine = new HintEngine(CLIENT_RULES.filter((r) => r.id === id));
  return (ctx: Partial<ClientHintContext>, sec: number) => {
    const { raised, ended } = engine.step(AT, { ...CALM, ...ctx }, sec * 1000);
    return { hint: raised[0], raised: raised.length, ended: ended.length };
  };
}
const wall = (side: "bid" | "ask", from: number, distPct: number) => ({ side, from, to: from + 1, price: from + 0.5, usdt: 850_000, distPct });

test("H06: a Wall 0.3% away or nearer, the nearest one; lets go 15% past it; repeats after 5 minutes", () => {
  const step = clientRule("H06");
  expect(step({ walls: [wall("bid", 996, 0.301)] }, 0)).toEqual(NOTHING);
  const { hint } = step({ walls: [wall("bid", 996, 0.3), wall("ask", 1001, 0.1)] }, 1);
  expect(hint).toMatchObject({ severity: "info", text: "Цена у плотности на продажу: 850K на 1001.5" });
  expect(hint!.payload).toEqual({ wall: "ask", price: 1001.5, usdt: 850_000, dist: 0.1 }); // no `side`: the marker is no arrow
  expect(step({ walls: [wall("ask", 1001, 0.345)] }, 2)).toEqual(NOTHING); // holds
  expect(step({ walls: [wall("ask", 1001, 0.346)] }, 3).ended).toBe(1);
  expect(step({ walls: [wall("ask", 1001, 0.1)] }, 300)).toEqual(NOTHING);
  expect(step({ walls: [wall("ask", 1001, 0.1)] }, 301).raised).toBe(1);
});

test("H06: the wider way out belongs to the Wall the Hint is about, not to another one", () => {
  const step = clientRule("H06");
  expect(step({ walls: [wall("bid", 996, 0.2)] }, 0).raised).toBe(1);
  expect(step({ walls: [wall("bid", 995, 0.32)] }, 1).ended).toBe(1);
});

test("the book and spread rules know no timeframe: switching it repeats nothing", () => {
  const engine = new HintEngine(CLIENT_RULES);
  const ctx: ClientHintContext = {
    ...CALM, walls: [wall("bid", 996, 0.1)], pulledWalls: [{ side: "bid", price: 1, usdt: 1, leftUsdt: 0 }],
    repeatedWalls: [{ side: "bid", from: 995, to: 997, price: 996, usdt: 1, pulls: 3 }],
    imbalance: { value: 0.9, heldMs: 60_000 }, spread: { bps: 9, medianBps: 1, ticks: 9, wideSec: 5 },
  };
  const { raised } = engine.step({ symbol: "BTCUSDT", tf: "1m" }, ctx, 0);
  expect(raised.map((h) => h.ruleId)).toEqual(["H06", "H07", "H29", "H13", "H19"]);
  for (const h of raised) expect(h).not.toHaveProperty("tf");
  engine.release();
  expect(engine.step({ symbol: "BTCUSDT", tf: "5m" }, ctx, 1000).raised).toEqual([]);
});

test("H07: the largest pulled Wall; repeats after 3 minutes", () => {
  const step = clientRule("H07");
  const pulled = (price: number, usdt: number) => ({ side: "bid" as const, price, usdt, leftUsdt: 10_000 });
  expect(step({ pulledWalls: [pulled(99.5, 300_000), pulled(98.5, 1_200_000)] }, 0).hint).toMatchObject({
    severity: "warning", text: "Плотность 1.2M на 98.5 снята, возможен спуфинг", payload: { wall: "bid", usdt: 1_200_000, left: 10_000 },
  });
  expect(step({}, 6).ended).toBe(1);
  expect(step({ pulledWalls: [pulled(97.5, 300_000)] }, 179)).toEqual(NOTHING);
  expect(step({ pulledWalls: [pulled(97.5, 300_000)] }, 180).raised).toBe(1);
});

test("H29: a Wall standing where Walls were pulled; keeps to its Wall, ends with it; repeats after 10 minutes", () => {
  const step = clientRule("H29");
  const wall = (price: number, usdt: number, pulls: number) => ({ side: "ask" as const, from: price - 0.5, to: price + 0.5, price, usdt, pulls });
  expect(step({ repeatedWalls: [wall(101, 2_000_000, 3), wall(103, 1_200_000, 4)] }, 0).hint).toMatchObject({
    severity: "warning", text: "Плотность 1.2M на 103: снимали 4 раза за 10 мин, возможен спуфинг", payload: { wall: "ask", price: 103, pulls: 4 },
  });
  // another level is pulled more often now: the card's own Wall still stands; at another zoom its bin is another one
  expect(step({ repeatedWalls: [wall(101, 2_000_000, 9), wall(103.2, 1_200_000, 4)] }, 1)).toEqual(NOTHING);
  expect(step({ repeatedWalls: [wall(101, 2_000_000, 9)] }, 2)).toMatchObject({ raised: 0, ended: 1 });
  expect(step({}, 3)).toEqual(NOTHING);
  expect(step({ repeatedWalls: [wall(101, 2_000_000, 9)] }, 599)).toEqual(NOTHING);
  expect(step({ repeatedWalls: [wall(101, 2_000_000, 9)] }, 600).hint?.text).toContain("снимали 9 раз ");
});

test("H13: |I| from 0.4 for more than 10 s; lets go under 0.34; the other side is another case; repeats after 2 minutes", () => {
  const step = clientRule("H13");
  const at = (value: number, heldSec: number, sec: number) => step({ imbalance: { value, heldMs: heldSec * 1000 } }, sec);
  expect(at(0.4, 10, 0)).toEqual(NOTHING);
  expect(at(0.39, 60, 1)).toEqual(NOTHING);
  expect(at(-0.4, 10.1, 2).hint).toMatchObject({ severity: "info", text: "Перевес продавцов в стакане 40%", payload: { side: "short", pct: 40 } });
  expect(at(-0.35, 0, 3)).toEqual(NOTHING); // holds
  expect(at(0.9, 1, 4).ended).toBe(1);
  expect(at(0.9, 11, 14)).toEqual(NOTHING); // the cooldown is the rule's, not the side's
  expect(at(0.9, 119, 122).hint!.text).toBe("Перевес покупателей в стакане 90%");
  expect(at(0.33, 0, 123).ended).toBe(1);
});

test("H19: a spread over 3 medians of its hour and 5 ticks, 5 seconds in a row; lets go 15% below; repeats after 5 minutes", () => {
  const step = clientRule("H19");
  const at = (bps: number, sec: number, medianBps = 1, ticks: number | null = 100, wideSec = 5) => step({ spread: { bps, medianBps, ticks, wideSec } }, sec);
  expect(at(3, 0)).toEqual(NOTHING);
  expect(at(1, 1, 0)).toEqual(NOTHING);
  expect(at(3.01, 2).hint).toMatchObject({
    severity: "warning", text: "Спред расширен до 3.01 б.п., вход дороже", payload: { bps: 3.01, median: 1 },
  });
  expect(at(2.56, 3)).toEqual(NOTHING);
  expect(at(2.55, 4).ended).toBe(1);
  expect(at(9, 301)).toEqual(NOTHING);
  expect(at(9, 302).raised).toBe(1);
  expect(at(1, 303).ended).toBe(1);
  // a median of one tick: 3 and 4 ticks are ordinary, 5 are a wide spread
  expect(at(9, 700, 1, 4)).toEqual(NOTHING);
  expect(at(9, 701, 1, null)).toEqual(NOTHING);
  expect(at(9, 702, 1, 5, 4)).toEqual(NOTHING); // not yet 5 seconds in a row
  expect(at(9, 703, 1, 5, 5).raised).toBe(1);
  expect(at(2.6, 704, 1, 5, 0)).toEqual(NOTHING); // a Hint that is shown stays by the hysteresis alone
  expect(at(9, 705, 1, 4).ended).toBe(1);
});

test("a rule's own timeframe wins over the evaluation's; restored Hints keep their cooldown", () => {
  const engine = new HintEngine([{ ...rule(60), tf: "15m" as const }]);
  engine.restore([
    { ruleId: "H16", symbol: "BTCUSDT", tf: "15m", ts: 10_000 }, { ruleId: "H16", symbol: "BTCUSDT", tf: "15m", ts: 5000 },
  ]);
  expect(engine.step(AT, { x: 11 }, 69_999).raised).toEqual([]);
  expect(engine.step(AT, { x: 11 }, 70_000).raised).toMatchObject([{ tf: "15m" }]);
});

test("a repeat needs the full threshold: inside the hysteresis band the Hint only holds", () => {
  const engine = new HintEngine([rule(60)]);
  const [first] = engine.step(AT, { x: 11 }, 0).raised;
  expect(engine.step(AT, { x: 9 }, 60_000)).toEqual({ raised: [], ended: [] });
  const repeat = engine.step(AT, { x: 10.1 }, 61_000);
  expect(repeat.ended).toEqual([first]);
  expect(repeat.raised).toMatchObject([{ payload: { x: 10.1 } }]);
});

test("H11: when the cascade goes over to the other side, the card about the first one ends at once", () => {
  const step = serverRule("H11");
  const at = (long: number, short: number, sec: number) => step({ cascadeUsdt: 200_000, liquidations: { long, short } }, sec);
  expect(at(250_000, 0, 0).hint!.payload.liquidated).toBe("long");
  expect(at(250_000, 3_000_000, 30)).toEqual(NOTHING); // both: what the card says is still so
  expect(at(100_000, 3_000_000, 31)).toEqual({ hint: undefined, raised: 0, ended: 1 }); // the cooldown is the rule's, not the side's
  expect(at(0, 180_000, 180)).toEqual(NOTHING);
  expect(at(0, 200_000, 181).hint!.payload).toMatchObject({ liquidated: "short", usdt: 200_000 });
  expect(at(190_000, 0, 182).ended).toBe(1); // longs have a threshold of their own to reach
});

test("H14: a reason that raised nothing gets no hysteresis from another one", () => {
  const step = serverRule("H14");
  expect(step({ funding8hPct: 0.05, longShortRatio: 2.2 }, 0).raised).toBe(1);
  expect(step({ funding8hPct: 0.01, longShortRatio: 2.2 }, 1).ended).toBe(1);
  expect(step({ funding8hPct: 0.01, longShortRatio: 2.2 }, 3601)).toEqual(NOTHING);
  expect(step({ funding8hPct: 0.01, longShortRatio: 2.5 }, 3602).hint!.payload.reason).toBe("ratio");
});
