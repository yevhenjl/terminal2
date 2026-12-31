import { describe, expect, test, vi } from "vitest";
import type { BreakoutRow, ImpulseRow } from "@/lib/screener/events";
import type { Candle, Side } from "@/lib/types";
import { DEFAULTS } from "@/config/defaults";
import { defaultSrThresholds } from "@/lib/settings/schema";
import { ratingEvent } from "./events";
import { pickSignals, RatingEngine, type BackgroundJob, type RatingContext, type RatingSettings } from "./rating-engine";

const T0 = Date.UTC(2026, 11, 18, 12); // 12:00 UTC
const M5 = 300_000;
const quietLog = { info: vi.fn(), warn: vi.fn() };

/** 300 closed 5m candles ending before T0: a steady climb of `slopePct` per candle with a ±0.2 % wiggle. */
function candles(slopePct: number, qv = 1_000_000): Candle[] {
  return Array.from({ length: 300 }, (_, i) => {
    const c = 100 * (1 + (slopePct / 100) * i) * (1 + 0.002 * Math.sin(i));
    return { t: T0 - (300 - i) * M5, o: c, h: c * 1.003, l: c * 0.997, c, v: qv / c, qv, takerBuyQv: qv * 0.6, trades: 10, closed: true };
  });
}

const SETTINGS: RatingSettings = {
  weights: DEFAULTS.rating.weights, thresholds: defaultSrThresholds(), takerFeeBps: DEFAULTS.fee.takerBps, directionMode: "auto",
};

/** `over` is read at every recalculation, so a test can change it on the way. */
function setup(over: Partial<RatingSettings> = {}, reversalSide?: (symbol: string) => Side | null) {
  const listeners = new Map<string, (m: unknown) => void>();
  const jobs: BackgroundJob[] = [];
  const engine = new RatingEngine({
    ws: { subscribe: (route, streams, listener) => { listeners.set(`${route}:${streams[0]}`, listener); return () => {}; } },
    loadHourly: vi.fn(async () => []),
    schedule: (job) => { jobs.push(job); return true; },
    loadFundingInfo: async () => new Map([["ETHUSDT", 4]]),
    oiChangePct: () => 2,
    settings: () => ({ ...SETTINGS, ...over }),
    ...(reversalSide && { reversalSide }),
    log: quietLog,
  });
  engine.start();
  const book = (symbol: string, bid: number, ask: number) =>
    listeners.get("public:!bookTicker")!({ e: "bookTicker", s: symbol, b: String(bid), a: String(ask) });
  const mark = (items: { s: string; r: string; T: number }[]) =>
    listeners.get("market:!markPrice@arr@1s")!(items.map((i) => ({ e: "markPriceUpdate", p: "1", ...i })));
  return { engine, book, mark, jobs };
}

const series: Record<string, Candle[]> = {
  BTCUSDT: candles(0.01, 50_000_000),
  ETHUSDT: candles(0.05, 20_000_000),
  SOLUSDT: candles(-0.05, 5_000_000),
  LOWUSDT: candles(0.05),
};

function ctx(over: Partial<RatingContext> = {}): RatingContext {
  return {
    ts: T0,
    universe: new Set(Object.keys(series)),
    candles5m: (s) => series[s] ?? null,
    turnover: (s) => (s === "LOWUSDT" ? 10_000_000 : 500_000_000),
    lastTickAt: () => T0 - 1000,
    impulses: [],
    breakouts: [],
    ...over,
  };
}

describe("RatingEngine", () => {
  test("a Reversal Setup in «Триггер» gives the side, and the overheat penalty goes; an active Signal comes before it", () => {
    // the last close is 3% higher: more than 3·ATR₅ from the EMA20
    const stretched = series.ETHUSDT.map((c, i, all) => (i < all.length - 1 ? c : { ...c, c: c.c * 1.03, h: c.c * 1.03 }));
    const over = { candles5m: (s: string) => (s === "ETHUSDT" ? stretched : (series[s] ?? null)) };
    const eth = (reversalSide?: (symbol: string) => Side | null, more: Partial<RatingContext> = {}) =>
      setup({}, reversalSide).engine.tick(ctx({ ...over, ...more }))!.rows.find((r) => r.symbol === "ETHUSDT")!;
    const plain = eth();
    expect(plain).toMatchObject({ side: "long", dSource: "hourReturn" });
    expect(plain.penalties.map((p) => p.code)).toContain("overheat");
    const short = eth((s) => (s === "ETHUSDT" ? "short" : null));
    expect(short).toMatchObject({ side: "short", dSource: "reversalSetup" });
    expect(short.penalties.map((p) => p.code)).not.toContain("overheat");
    const impulse = { id: "i", symbol: "ETHUSDT", side: "long", state: "active", m5Pct: 6, r5Pct: 5, since: T0 - 1000, tailSince: null, oiChg15mPct: null, rvol5m: null } as const;
    expect(eth(() => "short", { impulses: [impulse] })).toMatchObject({ side: "long", dSource: "signal" });
  });

  test("an applied calibration tells what each decile gave, until a weight, a threshold or the mode is another", () => {
    const { weights, thresholds } = SETTINGS;
    const deciles = [
      { decile: 1, n: 300, hitRate: 0.4, expectancyR: -0.3, from: 5, to: 9.9 }, { decile: 2, n: 300, hitRate: 0.6, expectancyR: 0.2, from: 10, to: 99 },
    ];
    const calibration = { runId: "r", weights: { ...weights }, thresholds: structuredClone(thresholds), directionMode: "momentum" as const, feeBps: SETTINGS.takerFeeBps, impulseMode: "move" as const, deciles };
    const event = (over: Partial<RatingSettings>) => setup({ directionMode: "momentum", impulseMode: "move", calibration, ...over }).engine.tick(ctx())!;
    const applied = event({});
    expect(applied.calibrated).toBe(true);
    for (const row of applied.rows) expect(row).toMatchObject({ calibrated: true, ...(row.sr >= 10 ? { expectancyR: 0.2, hitRate: 0.6 } : { expectancyR: -0.3, hitRate: 0.4 }) });
    expect(ratingEvent.parse(applied)).toEqual(applied);
    expect(event({ directionMode: "auto" }).calibrated).toBe(true); // works as momentum
    for (const other of [{ weights: { ...weights, eff: 25 } }, { thresholds: { ...thresholds, chopThreshold: 50 } }, { directionMode: "meanReversion" as const }, { calibration: null },
      { takerFeeBps: 4 }, { impulseMode: "volatility" as const }]) {
      const now = event(other);
      expect(now.calibrated).toBe(false);
      expect(now.rows.every((row) => row.expectancyR === null && row.hitRate === null && !row.calibrated)).toBe(true);
    }
  });

  test("rates the Universe, drops what fails the filters, orders by SR and recalculates every 5 s", async () => {
    const { engine } = setup();
    const event = engine.tick(ctx())!;
    expect(event.calibrated).toBe(false);
    expect(event.warmup).toEqual({ ready: 4, total: 4 });
    const symbols = event.rows.map((r) => r.symbol);
    expect(symbols).not.toContain("LOWUSDT"); // turnover under 20M
    expect(symbols.sort()).toEqual(["BTCUSDT", "ETHUSDT", "SOLUSDT"]);
    expect(event.rows.map((r) => r.rank)).toEqual([1, 2, 3]);
    for (let i = 1; i < event.rows.length; i++) expect(event.rows[i - 1].sr).toBeGreaterThanOrEqual(event.rows[i].sr);
    const sol = event.rows.find((r) => r.symbol === "SOLUSDT")!;
    expect(sol.side).toBe("short"); // falling hour, momentum
    expect(sol.dSource).toBe("hourReturn");
    expect(sol.expectancyR).toBeNull();
    // no spread yet: s_cost is left out, the rest is scaled back to 100
    expect(sol.components.cost).toBeUndefined();
    expect(sol.features.spreadBps).toBeNull();
    expect(sol.features.rvolSource).toBe("24h");
    expect(sol.reasons.length).toBeGreaterThan(0);
    expect(sol.reasons.length).toBeLessThanOrEqual(3);
    expect(engine.tick(ctx({ ts: T0 + 4000 }))).toBeNull();
    expect(engine.tick(ctx({ ts: T0 + 5000 }))).not.toBeNull();
  });

  test("the first by move to costs go with the first by SR, however low their SR, and keep their place in it", () => {
    const { showTop, showMoves } = DEFAULTS.rating;
    // the calm coins have the setups; the last one has none and moves the most
    const calm = Array.from({ length: showTop + showMoves + 5 }, (_, i) => `C${i}USDT`);
    const wild = series.SOLUSDT.map((c, i) => ({ ...c, h: c.c * 1.01, l: c.c * 0.99, qv: 1000, c: c.c * (i % 2 ? 1.004 : 1) }));
    const universe = new Set(["BTCUSDT", ...calm, "WILDUSDT"]);
    const { engine, book } = setup();
    engine.tick(ctx({ ts: T0 - 60_000, universe: new Set() })); // the time the spreads are of
    for (const symbol of universe) book(symbol, 100, 100.01);
    const { rows, scores } = engine.tick(ctx({ universe, candles5m: (s) => (s === "WILDUSDT" ? wild : s === "BTCUSDT" ? series.BTCUSDT : series.ETHUSDT) }))!;
    const last = rows.at(-1)!;
    expect(last.symbol).toBe("WILDUSDT");
    expect(last.rank).toBe(Object.keys(scores).length);
    expect(last.rank).toBeGreaterThan(showTop);
    expect(rows.length).toBeLessThanOrEqual(showTop + showMoves);
    expect(rows.map((r) => r.rank)).toEqual([...rows.map((r) => r.rank)].sort((a, b) => a - b));
  });

  test("a row tells since when it has its side and how often that changed", () => {
    let side: Side | null = null;
    const { engine } = setup({}, () => side);
    const eth = (ts: number) => engine.tick(ctx({ ts, lastTickAt: () => ts }))!.rows.find((r) => r.symbol === "ETHUSDT")!;
    expect(eth(T0)).toMatchObject({ side: "long", sideSince: T0, sideFlips: 0 });
    side = "short";
    expect(eth(T0 + 60_000)).toMatchObject({ side: "short", sideSince: T0 + 60_000, sideFlips: 1 });
    expect(eth(T0 + 120_000)).toMatchObject({ sideSince: T0 + 60_000, sideFlips: 1 });
  });

  test("filters: wide spread, stale tick, NATR outside 0.15–3 %, warming symbols have no row", () => {
    const { engine, book } = setup();
    book("ETHUSDT", 100, 100.2); // 20 bps > 10
    const flat = candles(0).map((k) => ({ ...k, h: k.c * 1.0001, l: k.c * 0.9999, c: 100, o: 100 }));
    const event = engine.tick(ctx({
      candles5m: (s) => (s === "SOLUSDT" ? flat : s === "BTCUSDT" ? null : series[s]),
      lastTickAt: (s) => (s === "LOWUSDT" ? T0 - 31_000 : T0),
      turnover: () => 500_000_000,
    }))!;
    expect(event.rows).toEqual([]);
    expect(event.warmup).toEqual({ ready: 3, total: 4 });
  });

  test("spread feeds s_cost; funding is normalised to 8 h by fundingInfo and penalised in the direction of d", async () => {
    const { engine, book, mark } = setup();
    engine.tick(ctx()); // starts the fundingInfo load
    await Promise.resolve();
    await Promise.resolve();
    book("ETHUSDT", 99.99, 100.01); // 2 bps
    // ETH pays every 4 h: 0.03 % per 4 h = 0.06 % per 8 h ≥ 0.05 % → «толпа уже там» for a long; payment in 2 min
    mark([{ s: "ETHUSDT", r: "0.0003", T: T0 + 5000 + 120_000 }]);
    const eth = engine.tick(ctx({ ts: T0 + 5000 }))!.rows.find((r) => r.symbol === "ETHUSDT")!;
    expect(eth.side).toBe("long");
    expect(eth.features.spreadBps).toBeCloseTo(2, 3);
    expect(eth.components.cost).toBeDefined();
    expect(eth.features.funding8h).toBeCloseTo(0.06, 6);
    const codes = eth.penalties.map((p) => p.code);
    expect(codes).toContain("crowdedFunding");
    expect(codes).toContain("fundingSoon");
    // the wiggle of the test candles is a saw: CHOP > 61.8 everywhere
    expect(codes).toContain("chop");
  });

  test("an active Signal gives d and s_setup; the 1h profile is loaded once a day and replaces the 24h RVOL", async () => {
    const { engine, jobs } = setup();
    const breakout = {
      id: "b", symbol: "ETHUSDT", side: "short", state: "breaking", level: 1, price: 1, distPct: 0, distAtr: 0, rvol: 2,
      oiChg3Pct: 1, strength: 80, overheated: false, since: T0, stateSince: T0,
    } as BreakoutRow;
    const first = engine.tick(ctx({ breakouts: [breakout] }))!;
    const eth = first.rows.find((r) => r.symbol === "ETHUSDT")!;
    expect(eth.side).toBe("short");
    expect(eth.dSource).toBe("signal");
    expect(eth.signal).toEqual({ kind: "breakout15m", state: "breaking", strength: 80 });
    expect(eth.components.setup).toBeCloseTo(0.64, 9); // 0.8 × 80 / 100
    expect(jobs.map((j) => j.key).sort()).toEqual(["BTCUSDT@tod", "ETHUSDT@tod", "SOLUSDT@tod"]);
    expect(jobs[0].weight).toBe(2); // limit 336

    // the profile: 5 M per 1h candle at 11:00 UTC over the last days (at 12:00 the window 11:00–11:55 is hour 11)
    const hourly = Array.from({ length: 5 }, (_, d) => ({ ...series.ETHUSDT[0], t: T0 - 3_600_000 - (d + 1) * 86_400_000, qv: 5_000_000, closed: true }));
    const { engine: e2, jobs: jobs2 } = setup();
    (e2 as unknown as { opts: { loadHourly: () => Promise<Candle[]> } }).opts.loadHourly = async () => hourly;
    e2.tick(ctx());
    await jobs2.find((j) => j.key === "ETHUSDT@tod")!.run();
    const row = e2.tick(ctx({ ts: T0 + 5000 }))!.rows.find((r) => r.symbol === "ETHUSDT")!;
    expect(row.features.rvolSource).toBe("tod");
    // 12 candles × 20 M = 240 M in the last hour against a mean 11:00 hour of 5 M → 48×
    expect(row.features.rvolTod1h).toBe(48);
  });

  test("weights come from the settings at every recalculation", () => {
    const onlyLiq = { eff: 0, cost: 0, act: 0, setup: 0, liq: 1, vol: 0, flow: 0, ind: 0 };
    const { engine } = setup({ weights: onlyLiq });
    const rows = engine.tick(ctx())!.rows;
    // liq = log₁₀(500M / 20M) / log₁₀ 50 = 0.8228 → SR 82.3 minus penalties
    const btc = rows.find((r) => r.symbol === "BTCUSDT")!;
    const penalty = btc.penalties.reduce((s, p) => s + p.points, 0);
    expect(btc.srRaw).toBeCloseTo(Math.max(0, 82.3 - penalty), 1);
  });

  test("a weight changed between recalculations applies at the next one, no restart", () => {
    const over: Partial<RatingSettings> = {};
    const { engine } = setup(over);
    const before = engine.tick(ctx())!.rows.find((r) => r.symbol === "BTCUSDT")!;
    over.weights = { eff: 0, cost: 0, act: 0, setup: 0, liq: 1, vol: 0, flow: 0, ind: 0 };
    expect(engine.tick(ctx({ ts: T0 + 1000 }))).toBeNull(); // not yet 5 s
    const after = engine.tick(ctx({ ts: T0 + 5000 }))!.rows.find((r) => r.symbol === "BTCUSDT")!;
    const penalty = after.penalties.reduce((s, p) => s + p.points, 0);
    expect(after.srRaw).toBeCloseTo(Math.max(0, 82.3 - penalty), 1);
    expect(after.srRaw).not.toBeCloseTo(before.srRaw, 1);
  });

  test("thresholds and the taker fee changed between recalculations apply at the next one, no restart", () => {
    const over: Partial<RatingSettings> = {};
    const { engine, book } = setup(over);
    book("ETHUSDT", 99.99, 100.01); // 2 bps
    const at = (n: number) => engine.tick(ctx({ ts: T0 + n * 5000 }))!.rows;
    const eth = (rows: ReturnType<typeof at>) => rows.find((r) => r.symbol === "ETHUSDT");
    const before = eth(at(0))!;
    expect(before.penalties).toContainEqual({ code: "chop", points: 10 });
    const natr = before.features.natr5!;
    expect(before.features.costRatio).toBeCloseTo((0.02 + 0.1) / natr, 2);

    over.takerFeeBps = 2;
    over.thresholds = { ...defaultSrThresholds(), penalties: { ...defaultSrThresholds().penalties, chop: 4 } };
    const after = eth(at(1))!;
    expect(after.features.costRatio).toBeCloseTo((0.02 + 0.04) / natr, 2);
    expect(after.penalties).toContainEqual({ code: "chop", points: 4 });

    over.thresholds = { ...defaultSrThresholds(), maxSpreadBps: 1 };
    expect(eth(at(2))).toBeUndefined();
    over.thresholds = { ...defaultSrThresholds(), minQuoteVol24h: 600_000_000 }; // the test's coins turn over 500 M
    expect(at(3)).toEqual([]);
    over.thresholds = { ...defaultSrThresholds(), natr5: { zeroBelowPct: natr + 1, fullFromPct: natr + 2, fullToPct: natr + 3, zeroAbovePct: natr + 4 } };
    expect(eth(at(4))).toBeUndefined();
  });

  test("scores carry the smoothed SR of every rated symbol; betas every warm Universe symbol, filtered ones too", () => {
    const { engine } = setup();
    const event = engine.tick(ctx())!;
    expect(Object.keys(event.scores).sort()).toEqual(event.rows.map((r) => r.symbol).sort());
    for (const r of event.rows) expect(event.scores[r.symbol]).toEqual({ sr: r.sr, side: r.side });
    expect(event.betas.BTCUSDT).toBe(1);
    expect(event.betas.LOWUSDT).toEqual(expect.any(Number)); // under 20M: no SR, but β for the context strip
    expect(event.betas.ETHUSDT).toBe(event.rows.find((r) => r.symbol === "ETHUSDT")!.features.beta);
    expect(event.betas.NOPEUSDT).toBeUndefined();
  });

  test("instantSr counts a Signal raised this second at once; null for a symbol the rating does not rate", () => {
    const { engine } = setup();
    const plain = engine.tick(ctx())!.rows.find((r) => r.symbol === "ETHUSDT")!;
    const conf = { symbol: "ETHUSDT", side: "long", state: "confirmed", strength: 100 } as BreakoutRow;
    const sr = engine.instantSr("ETHUSDT", ctx({ breakouts: [conf] }))!;
    expect(sr).toBeGreaterThan(plain.srRaw);
    expect(engine.latest()!.rows.find((r) => r.symbol === "ETHUSDT")!.srRaw).toBe(plain.srRaw); // the rating is untouched
    // the Signal being notified is scored for its own side, even when another Signal of the symbol wins d
    const shortImpulse = { symbol: "ETHUSDT", side: "short", state: "active" } as ImpulseRow;
    const longBreak = { kind: "breakout15m", side: "long", state: "breaking", strength: 60 } as const;
    const own = engine.instantSr("ETHUSDT", ctx({ impulses: [shortImpulse] }), longBreak)!;
    expect(own).toBe(engine.instantSr("ETHUSDT", ctx(), longBreak));
    expect(own).not.toBe(engine.instantSr("ETHUSDT", ctx({ impulses: [shortImpulse] })));
    expect(engine.instantSr("LOWUSDT", ctx())).toBeNull(); // filtered out
    expect(engine.instantSr("NOPEUSDT", ctx())).toBeNull(); // not in the Universe
  });

  test("pickSignals: an active Impulse or a Breakout that has not failed; the strongest setup wins", () => {
    const imp = { symbol: "A", side: "long", state: "active" } as ImpulseRow;
    const tail = { symbol: "B", side: "long", state: "tail" } as ImpulseRow;
    const prep = { symbol: "A", side: "short", state: "preparing", strength: 90 } as BreakoutRow;
    const conf = { symbol: "C", side: "short", state: "confirmed", strength: 60 } as BreakoutRow;
    const failed = { symbol: "D", side: "short", state: "failed", strength: 60 } as BreakoutRow;
    const out = pickSignals([imp, tail], [prep, conf, failed]);
    expect(out.get("A")).toEqual({ kind: "breakout15m", side: "short", state: "preparing", strength: 90 }); // 0.54 > 0.5
    expect(out.has("B")).toBe(false);
    expect(out.get("C")?.side).toBe("short");
    expect(out.has("D")).toBe(false);
  });
});

describe("RatingEngine: review fixes", () => {
  test("RVOLᵗᵒᵈ divides by the hour the window sits in: at 14:02 the window 13:00–13:55 is hour 13", async () => {
    const at = Date.UTC(2026, 11, 18, 14, 2);
    const shift = (list: Candle[]) => list.map((k) => ({ ...k, t: k.t + 2 * 3_600_000 })); // last closed opens 13:55
    const s: Record<string, Candle[]> = { ...series, ETHUSDT: shift(series.ETHUSDT), BTCUSDT: shift(series.BTCUSDT) };
    const hourly = [
      { ...s.ETHUSDT[0], t: Date.UTC(2026, 11, 17, 13), qv: 10_000_000, closed: true },
      { ...s.ETHUSDT[0], t: Date.UTC(2026, 11, 17, 14), qv: 1_000_000, closed: true },
    ];
    const { engine, jobs } = setup();
    (engine as unknown as { opts: { loadHourly: () => Promise<Candle[]> } }).opts.loadHourly = async () => hourly;
    const c = ctx({ ts: at, candles5m: (x) => s[x] ?? null, lastTickAt: () => at });
    engine.tick(c);
    await jobs.find((j) => j.key === "ETHUSDT@tod")!.run();
    const row = engine.tick({ ...c, ts: at + 5000 })!.rows.find((r) => r.symbol === "ETHUSDT")!;
    // 240 M over the hour against hour 13's 10 M (hour 14 would give 240×)
    expect(row.features.rvolTod1h).toBe(24);
  });

  test("β survives a benchmark one candle behind: the pairs are collected further back", () => {
    const { engine } = setup();
    const btcBehind = series.BTCUSDT.slice(0, -1);
    const full = engine.tick(ctx())!.rows.find((r) => r.symbol === "ETHUSDT")!;
    const { engine: e2 } = setup();
    const behind = e2.tick(ctx({ candles5m: (x) => (x === "BTCUSDT" ? btcBehind : series[x] ?? null) }))!.rows.find((r) => r.symbol === "ETHUSDT")!;
    expect(full.features.beta).not.toBeNull();
    expect(behind.features.beta).not.toBeNull();
    expect(behind.components.ind).toBeDefined();
  });

  test("a feed with no data for any symbol is reported; with remote loads off nothing is asked for", () => {
    const listeners = new Map<string, (m: unknown) => void>();
    const jobs: BackgroundJob[] = [];
    const loadFundingInfo = vi.fn(async () => new Map<string, number>());
    const engine = new RatingEngine({
      ws: { subscribe: (route, streams, l) => { listeners.set(`${route}:${streams[0]}`, l); return () => {}; } },
      loadHourly: vi.fn(async () => []), schedule: (job) => { jobs.push(job); return true; }, loadFundingInfo,
      oiChangePct: () => 2, settings: () => SETTINGS, remoteLoads: false, log: quietLog,
    });
    const event = engine.tick(ctx())!;
    expect(event.gaps).toEqual(["spread", "funding"]);
    expect(jobs).toEqual([]);
    expect(loadFundingInfo).not.toHaveBeenCalled();
  });
});
