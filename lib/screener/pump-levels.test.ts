import { expect, test, vi } from "vitest";
import type { Candle, Hint } from "@/lib/types";
import type { ImpulseRow } from "./events";
import { PumpLevelWatch, PumpRise, type PumpMarket } from "./pump-levels";

const H4 = 14_400_000;
const T0 = Date.UTC(2026, 11, 22, 8); // a 4h period opens here
const START = T0 + 3_600_000;

/** Closed 4h candles before `until`: a zone 45 800–45 900 of strength 6+ (three tops), and `ph` as the High of the last one. */
const candles = (until: number, ph = 45_400): Candle[] => Array.from({ length: 120 }, (_, i) => {
  const n = 120 - i; // 1 = the last closed
  const top = n === 8 || n === 28 || n === 48;
  return {
    t: until - n * H4, o: 45_000, c: top ? 45_800 : 45_010, l: 44_900, h: n === 1 ? ph : top ? 45_900 : 45_100,
    v: 1, qv: 1, takerBuyQv: 0, trades: 1, closed: true,
  };
});
const row = (over: Partial<ImpulseRow> = {}): ImpulseRow => ({
  id: "i1", symbol: "SOLUSDT", side: "long", state: "active", m5Pct: 5.2, r5Pct: 5, since: START, tailSince: null, oiChg15mPct: null, rvol5m: null, ...over,
});

function setup(load = async () => candles(T0), startAt = START) {
  let ts = startAt;
  const loadKlines = vi.fn(load);
  const log = { info: vi.fn(), warn: vi.fn() };
  const watch = new PumpLevelWatch({ loadKlines, now: () => ts, log });
  const market = (m: PumpMarket) => () => m;
  /** One look a second at each of the prices; the loads settle in between. */
  const at = async (prices: number[], rows: ImpulseRow[] = [row()], low = 45_000, tickSize = "0.1"): Promise<Hint[]> => {
    const out: Hint[] = [];
    for (const price of prices) {
      out.push(...watch.step(ts, rows, market({ price, low, tickSize })));
      for (let i = 0; i < 5; i++) await Promise.resolve();
      ts += 1000;
    }
    return out;
  };
  return { watch, at, loadKlines, log, skip: (ms: number) => { ts += ms; }, now: () => ts };
}

test("a pump comes to the 4h High, then to the strong zone: one Hint each, no side in them", async () => {
  const { at, loadKlines } = setup();
  const hints = await at([45_300, 45_350, 45_399, 45_400, 45_500, 45_799, 45_810, 45_850]);
  expect(hints.map((h) => h.text)).toEqual(["Памп SOLUSDT дошёл до 4ч PH 45400", expect.stringMatching(/^Памп SOLUSDT дошёл до зоны 4ч 45800–45900 \(сила \d+\)$/)]);
  expect(hints[0]).toMatchObject({ ruleId: "H28", severity: "warning", symbol: "SOLUSDT", tf: "5m", ts: START + 3000, payload: { level: "PH", from: 45_400, to: 45_400, tf: "4h", beyond: 0 } });
  expect(hints.every((h) => h.payload.side === undefined)).toBe(true);
  expect(loadKlines).toHaveBeenCalledTimes(1);
  expect(loadKlines).toHaveBeenCalledWith("SOLUSDT", "4h", 499);
});

test("levels passed before the pump was one: the nearest, with how far beyond it the price is", async () => {
  const near = setup();
  expect((await near.at([45_500, 45_500, 45_500])).map((h) => h.text)).toEqual(["Памп SOLUSDT дошёл до 4ч PH 45400"]);
  const far = setup();
  const hints = await far.at([47_000, 47_000]);
  expect(hints.map((h) => h.text)).toEqual([expect.stringMatching(/^Памп SOLUSDT выше зоны 4ч 45800–45900 \(сила \d+\) на 2\.4%$/)]);
});

test("the edges of a zone are rounded to the tick", async () => {
  const { at } = setup();
  const [hint] = await at([45_300, 45_300, 45_850], [row()], 45_000, "7");
  expect([Number(hint.payload.from) % 7, Number(hint.payload.to) % 7]).toEqual([0, 0]);
});

test("a level below the start of the pump is not in its way", async () => {
  const { at } = setup();
  expect(await at([45_700, 45_750], [row()], 45_450)).toEqual([]);
});

test("falls, ended rows and symbols without a price are not watched", async () => {
  const { at, watch, loadKlines } = setup();
  expect(await at([45_500, 45_500], [row({ side: "short" }), row({ state: "expired" })])).toEqual([]);
  expect(watch.step(START, [row()], () => null)).toEqual([]);
  expect(loadKlines).not.toHaveBeenCalled();
});

test("the same level is quiet for an hour, also in a new pump and after a restart; then it is told again", async () => {
  const { at, skip, now } = setup();
  const [told] = await at([45_300, 45_300, 45_400]);
  expect(await at([45_300, 45_400])).toEqual([]);
  await at([45_300], []); // the Impulse left the table
  expect(await at([45_300, 45_300, 45_400])).toEqual([]);

  const restarted = setup(undefined, now());
  restarted.watch.restore([told]);
  expect(await restarted.at([45_300, 45_300, 45_400])).toEqual([]);

  skip(3_600_000);
  expect((await at([45_300, 45_400])).map((h) => h.payload.level)).toEqual(["PH"]);
});

test("the hour runs from the Hint, not from the silent touches after it", async () => {
  const { at, skip } = setup();
  expect(await at([45_300, 45_300, 45_400])).toHaveLength(1);
  skip(50 * 60_000);
  expect(await at([45_300, 45_400])).toEqual([]);
  skip(10 * 60_000);
  expect(await at([45_300, 45_400])).toHaveLength(1);
});

test("a pump taken back after a restart: its own move tells where it began, the price window does not reach back yet", async () => {
  const { at } = setup();
  expect((await at([45_420, 45_420], [row({ since: START - 120_000 })], 45_420)).map((h) => h.payload.level)).toEqual(["PH"]);
});

test("a new 4h period: no level until its closing candle is final, then the new High", async () => {
  let load = candles(T0);
  const { at, skip, loadKlines } = setup(async () => load);
  await at([45_300, 45_300]);
  skip(T0 + H4 - START - 2000); // exactly the new period's open
  load = candles(T0 + H4, 45_600);
  expect(await at([45_390, 45_450, 45_450, 45_450, 45_450])).toEqual([]);
  expect(loadKlines).toHaveBeenCalledTimes(1);
  expect((await at([45_450, 45_450, 45_600])).map((h) => h.text)).toEqual(["Памп SOLUSDT дошёл до 4ч PH 45600"]);
  expect(loadKlines).toHaveBeenCalledTimes(2);
});

test("a failed load is tried again after 15 s, and what was passed meanwhile is told", async () => {
  let fail = true;
  const { at, loadKlines, log } = setup(async () => {
    if (fail) throw new Error("418");
    return candles(T0);
  });
  expect(await at(Array<number>(10).fill(45_300))).toEqual([]);
  expect(loadKlines).toHaveBeenCalledTimes(1);
  expect(log.warn).toHaveBeenCalledTimes(1);
  fail = false;
  expect((await at(Array<number>(10).fill(45_420))).map((h) => h.payload.level)).toEqual(["PH"]);
  expect(loadKlines).toHaveBeenCalledTimes(2);
});

test("a rise is a row from 5% on, and for 30 s after it was last 5%", () => {
  const rise = new PumpRise();
  rise.step(null, START);
  rise.step(4.9, START);
  expect(rise.row("NOTUSDT", START)).toBeNull();
  rise.step(6.754, START + 1000);
  expect(rise.row("NOTUSDT", START + 1000)).toEqual({ symbol: "NOTUSDT", side: "long", state: "active", m5Pct: 6.75, since: START + 1000 });
  rise.step(3, START + 2000);
  expect(rise.row("NOTUSDT", START + 2000)).toMatchObject({ state: "tail", m5Pct: 6.75, since: START + 1000 });
  rise.step(5.1, START + 20_000); // the same rise goes on
  expect(rise.row("NOTUSDT", START + 20_000)).toMatchObject({ state: "active", since: START + 1000 });
  expect(rise.row("NOTUSDT", START + 50_000)).not.toBeNull();
  expect(rise.row("NOTUSDT", START + 51_000)).toBeNull();
});

test("a rise that lapses and comes back is the same pump: no level it was above all the time, but one reached anew", async () => {
  const { at, loadKlines, skip } = setup();
  // the PH is passed with the zone, which is nearer and told
  expect((await at([45_300, 45_300, 45_810])).map((h) => h.payload.level)).toEqual(["zone"]);
  await at([45_600, 45_600], []);
  expect(await at([45_610, 45_650])).toEqual([]);
  await at([45_350], []); // back under the PH
  expect((await at([45_410])).map((h) => h.payload.level)).toEqual(["PH"]);
  expect(loadKlines).toHaveBeenCalledTimes(1);

  await at([45_410], []);
  skip(301_000);
  await at([45_410], []);
  await at([45_410]);
  expect(loadKlines).toHaveBeenCalledTimes(2); // forgotten after the 5 minutes of the window
});
