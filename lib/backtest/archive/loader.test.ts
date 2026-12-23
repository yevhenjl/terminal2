import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { parseKlineRows } from "@/lib/exchange/binance/klines";
import type { Candle } from "@/lib/types";
import { DAY_MS, dayName } from "./files";
import { ArchiveLoader } from "./loader";
import { klineFormat } from "./parse";

const FIXTURES = join(process.cwd(), "fixtures/binance/archive");
const NOW = Date.parse("2026-12-23T07:00:00Z");
const at = (date: string) => Date.parse(`${date}T00:00:00Z`);

let cacheDir: string;
beforeEach(() => { cacheDir = mkdtempSync(join(tmpdir(), "archive-")); });
afterEach(() => rmSync(cacheDir, { recursive: true, force: true }));

/** A ZIP with one deflated file, as the site packs them. */
function zip(name: string, text: string): Buffer {
  const data = Buffer.from(text);
  const packed = deflateRawSync(data);
  const file = Buffer.from(name);
  const common = Buffer.alloc(26); // version needed … extra length, the same in both headers
  common.writeUInt16LE(20, 0);
  common.writeUInt16LE(8, 4);
  common.writeUInt32LE(crc32(data), 10);
  common.writeUInt32LE(packed.length, 14);
  common.writeUInt32LE(data.length, 18);
  common.writeUInt16LE(file.length, 22);
  const local = Buffer.concat([Buffer.from("PK\x03\x04"), common, file, packed]);
  const central = Buffer.concat([Buffer.from("PK\x01\x02"), Buffer.from([20, 0]), common, Buffer.alloc(14), file]);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, end]);
}

/** Hourly klines of whole days, as CSV without a header. */
const hourly = (...dates: string[]) => dates.flatMap((date) => Array.from({ length: 24 }, (_, h) => {
  const t = at(date) + h * 3_600_000;
  return `${t},10,12,9,11,5,${t + 3_599_999},55,3,2,22,0`;
})).join("\n");

const candlesOf = (date: string): Candle[] => hourly(date).split("\n").map((line) => klineFormat("1h").parse(line.split(",")));

/** For loaders that must not reach the real Binance. */
const noRest = { load: async () => [] };

/** The site: the files by name without `.zip`, a real or made up one each. Counts what is asked for. */
class Site {
  files = new Map<string, { zip: Buffer; checksum: string }>();
  asked: string[] = [];

  add(name: string, csv: string) {
    const data = zip(`${name}.csv`, csv);
    this.files.set(name, { zip: data, checksum: `${createHash("sha256").update(data).digest("hex")}  ${name}.zip\n` });
  }

  addFixture(name: string) {
    this.files.set(name, {
      zip: readFileSync(join(FIXTURES, `${name}.zip`)), checksum: readFileSync(join(FIXTURES, `${name}.zip.CHECKSUM`), "utf8"),
    });
  }

  fetch = (async (input: string | URL | Request) => {
    const file = decodeURIComponent(String(input)).split("/").at(-1)!;
    this.asked.push(file);
    const entry = this.files.get(file.replace(/\.zip(\.CHECKSUM)?$/, ""));
    if (!entry) return new Response("NoSuchKey", { status: 404 });
    if (file.endsWith(".CHECKSUM") && entry.checksum === "") return new Response("NoSuchKey", { status: 404 });
    return new Response(file.endsWith(".CHECKSUM") ? entry.checksum : new Uint8Array(entry.zip));
  }) as typeof fetch;
}

function setup(options: { now?: number; rest?: (symbol: string, interval: string, day: number) => Promise<Candle[]> } = {}) {
  const site = new Site();
  const rest = vi.fn(options.rest ?? (async () => []));
  const log = { info: vi.fn(), warn: vi.fn() };
  const loader = new ArchiveLoader({
    cacheDir, baseUrl: "https://archive.test", fetch: site.fetch, sleep: async () => {}, restDays: { load: rest },
    now: () => options.now ?? NOW, log,
  });
  return { site, rest, log, loader };
}

const cached = (symbol: string, series: string) => {
  const dir = join(cacheDir, symbol, series);
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};

test("a real day of BTCUSDT: verified, parsed into candles, and the next load reads the cache", async () => {
  const { site, rest, loader } = setup();
  site.addFixture("BTCUSDT-1m-2026-12-21");
  const range = { symbol: "BTCUSDT", interval: "1m", from: at("2026-12-21"), to: at("2026-12-22") } as const;

  const { rows, gaps } = await loader.klines(range);
  expect(gaps).toEqual([]);
  expect(rows).toHaveLength(1440);
  expect(rows[0]).toEqual({
    t: 1797811200000, o: 46418.3, h: 46438.7, l: 46393.3, c: 46411.1, v: 132.544, qv: 6151890.3955,
    takerBuyQv: 3381054.594, trades: 4097, closed: true,
  });
  expect(rows.every((c, i) => c.t === range.from + i * 60_000)).toBe(true);
  expect(cached("BTCUSDT", "1m")).toEqual(["2026-12-21.csv"]);

  site.asked = [];
  expect(await loader.klines(range)).toEqual({ rows, gaps });
  expect(site.asked).toEqual([]);
  expect(rest).not.toHaveBeenCalled();
});

test("a load that is called off asks for no more files", async () => {
  const { site, loader } = setup();
  const abort = new AbortController();
  site.addFixture("BTCUSDT-1m-2026-12-21");
  const loading = loader.klines({ symbol: "BTCUSDT", interval: "1m", from: at("2026-12-01"), to: at("2026-12-22"), signal: abort.signal });
  abort.abort(new Error("called off"));
  await expect(loading).rejects.toThrow("called off");
  const asked = site.asked.length;
  await new Promise((done) => setTimeout(done, 20));
  expect(site.asked.length).toBe(asked);
  expect(asked).toBeLessThan(10);
});

test("the archive's candles are those of REST, field by field", async () => {
  const { site, loader } = setup();
  site.addFixture("BTCUSDT-5m-2026-12-17");
  const recorded = JSON.parse(readFileSync(join(process.cwd(), "fixtures/binance/klines-BTCUSDT-5m-120.json"), "utf8")) as
    { fetchedAt: number; rows: unknown };
  const { rows } = await loader.klines({ symbol: "BTCUSDT", interval: "5m", from: at("2026-12-17"), to: at("2026-12-18") });
  const byTime = new Map(rows.map((c) => [c.t, c]));
  const rest = parseKlineRows(recorded.rows, recorded.fetchedAt).filter((c) => c.closed && c.t >= at("2026-12-17"));
  expect(rest.length).toBeGreaterThan(90);
  for (const candle of rest) expect(byTime.get(candle.t)).toEqual(candle);
});

test("a wrong checksum rejects the file: tried twice, not cached, named as a gap", async () => {
  const { site, log, loader } = setup();
  site.addFixture("BTCUSDT-1m-2026-12-21");
  const file = site.files.get("BTCUSDT-1m-2026-12-21")!;
  file.zip = Buffer.from(file.zip);
  file.zip[5000] ^= 1;
  const { rows, gaps } = await loader.klines({ symbol: "BTCUSDT", interval: "1m", from: at("2026-12-21"), to: at("2026-12-22") });
  expect(rows).toEqual([]);
  expect(gaps).toEqual([{ date: "2026-12-21", reason: "rejected", detail: expect.stringContaining("CHECKSUM says f9afe680") }]);
  expect(site.asked.filter((f) => f.endsWith(".zip"))).toHaveLength(2);
  expect(cached("BTCUSDT", "1m")).toEqual([]);
  expect(log.warn).toHaveBeenCalledOnce();
});

test("no CHECKSUM, one about another file, other columns and times in µs reject the file too", async () => {
  const load = async (change: (site: Site) => void) => {
    const { site, loader } = setup();
    site.add("BTCUSDT-1h-2026-12-10", hourly("2026-12-10"));
    change(site);
    return (await loader.klines({ symbol: "BTCUSDT", interval: "1h", from: at("2026-12-10"), to: at("2026-12-11") })).gaps[0];
  };
  const name = "BTCUSDT-1h-2026-12-10";
  expect(await load((s) => { s.files.get(name)!.checksum = s.files.get(name)!.checksum.replace("12-10", "12-11"); }))
    .toMatchObject({ reason: "rejected", detail: expect.stringContaining("something else") });
  expect(await load((s) => s.add(name, `open_time,price\n${at("2026-12-10")},5`)))
    .toMatchObject({ reason: "rejected", detail: expect.stringContaining("unknown columns") });
  expect(await load((s) => { s.files.get(name)!.checksum = ""; }))
    .toMatchObject({ reason: "rejected", detail: expect.stringContaining("no CHECKSUM") });
  // times in µs, as Binance's spot archives have them since 2025
  expect(await load((s) => s.add(name, hourly("2026-12-10").replace(/^(\d{13}),/gm, "$1000,"))))
    .toMatchObject({ reason: "rejected", detail: expect.stringContaining("outside 2026-12-10") });
});

test("many missing days of a finished month come from the monthly file, cut into days", async () => {
  const { site, loader } = setup();
  const days = Array.from({ length: 30 }, (_, i) => dayName(at("2026-11-01") + i * DAY_MS));
  site.add("BTCUSDT-1h-2026-11", hourly(...days));
  const range = { symbol: "BTCUSDT", interval: "1h", from: at("2026-11-05"), to: at("2026-11-25") } as const;
  const { rows, gaps } = await loader.klines(range);
  expect(rows).toHaveLength(20 * 24);
  expect(gaps).toEqual([]);
  expect(site.asked.sort()).toEqual(["BTCUSDT-1h-2026-11.zip", "BTCUSDT-1h-2026-11.zip.CHECKSUM"]);
  expect(cached("BTCUSDT", "1h").filter((f) => f.endsWith(".csv"))).toHaveLength(30);
  // the days of the month outside the range are kept as well
  site.asked = [];
  expect((await loader.klines({ ...range, from: at("2026-11-01") })).rows).toHaveLength(24 * 24);
  expect(site.asked).toEqual([]);
});

test("a rejected or missing monthly file leaves the daily ones; a few days do not ask for the month", async () => {
  const { site, loader } = setup();
  const days = Array.from({ length: 30 }, (_, i) => dayName(at("2026-11-01") + i * DAY_MS));
  for (const day of days) site.add(`BTCUSDT-1h-${day}`, hourly(day));
  site.add("BTCUSDT-1h-2026-11", hourly(...days));
  site.files.get("BTCUSDT-1h-2026-11")!.checksum = `${"0".repeat(64)}  BTCUSDT-1h-2026-11.zip`;
  const few = await loader.klines({ symbol: "BTCUSDT", interval: "1h", from: at("2026-11-20"), to: at("2026-11-23") });
  expect(few.rows).toHaveLength(72);
  expect(site.asked).not.toContain("BTCUSDT-1h-2026-11.zip");
  const all = await loader.klines({ symbol: "BTCUSDT", interval: "1h", from: at("2026-11-01"), to: at("2026-12-01") });
  expect(site.asked).toContain("BTCUSDT-1h-2026-11.zip");
  expect(all.rows).toHaveLength(30 * 24);
  expect(all.gaps).toEqual([]);
});

test("a coin listed in mid-month: its month is downloaded once, the days before are asked for again and stay gaps", async () => {
  const { site, rest, loader } = setup();
  const listed = Array.from({ length: 10 }, (_, i) => dayName(at("2026-10-22") + i * DAY_MS));
  site.add("NEWUSDT-1h-2026-10", hourly(...listed));
  const range = { symbol: "NEWUSDT", interval: "1h", from: at("2026-10-01"), to: at("2026-11-01") } as const;
  const first = await loader.klines(range);
  expect(first.rows).toHaveLength(10 * 24);
  expect(first.gaps).toHaveLength(21);
  expect(first.gaps[0]).toEqual({ date: "2026-10-01", reason: "absent" });
  expect(rest).not.toHaveBeenCalled(); // too old
  site.asked = [];
  expect(await loader.klines(range)).toEqual(first);
  expect(site.asked).not.toContain("NEWUSDT-1h-2026-10.zip");

  // nothing says a day without a file will never get one
  site.add("NEWUSDT-1h-2026-10-05", hourly("2026-10-05"));
  expect((await loader.klines(range)).rows).toHaveLength(11 * 24);
});

test("a file weeks late: its day comes over REST, the days before the listing are not all asked for", async () => {
  const { site, rest, loader } = setup({ rest: async (_s, _i, day) => (day >= at("2026-12-05") ? candlesOf(dayName(day)) : []) });
  for (const day of ["2026-12-06", "2026-12-08"]) site.add(`NEWUSDT-1h-${day}`, hourly(day));
  const { rows, gaps } = await loader.klines({ symbol: "NEWUSDT", interval: "1h", from: at("2026-12-01"), to: at("2026-12-09") });
  expect(rows).toHaveLength(4 * 24);
  expect(rows.every((c, i) => i === 0 || c.t > rows[i - 1].t)).toBe(true);
  expect(gaps.map((g) => g.date)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
  expect(rest.mock.calls.map(([, , day]) => dayName(day))).toEqual(["2026-12-07", "2026-12-05", "2026-12-04"]);
});

test("a coin delisted today still gets its late day over REST", async () => {
  const { rest, loader } = setup({ rest: async (_s, _i, day) => (day === at("2026-12-20") ? candlesOf("2026-12-20") : []) });
  const { rows } = await loader.klines({ symbol: "OLDUSDT", interval: "1h", from: at("2026-12-20"), to: NOW });
  expect(rows).toHaveLength(24);
  expect(rest).toHaveBeenCalledTimes(4);
});

test("a rejected young day is taken over REST and not cached", async () => {
  const { site, loader } = setup({ rest: async (_s, _i, day) => candlesOf(dayName(day)) });
  site.add("BTCUSDT-1h-2026-12-20", "damaged");
  const { rows, gaps } = await loader.klines({ symbol: "BTCUSDT", interval: "1h", from: at("2026-12-20"), to: at("2026-12-21") });
  expect(rows).toHaveLength(24);
  expect(gaps).toEqual([]);
  expect(cached("BTCUSDT", "1h")).toEqual([]);
});

test("a day with missing rows is told, and gives those it has", async () => {
  const { site, loader } = setup();
  site.add("BTCUSDT-1h-2026-12-10", hourly("2026-12-10").split("\n").slice(9).join("\n"));
  const { rows, gaps } = await loader.klines({ symbol: "BTCUSDT", interval: "1h", from: at("2026-12-10"), to: at("2026-12-11") });
  expect(rows).toHaveLength(15);
  expect(gaps).toEqual([{ date: "2026-12-10", reason: "partial", detail: "15 of 24 rows" }]);
});

test("the month still running has no monthly file to ask for", async () => {
  const { site, loader } = setup();
  await loader.klines({ symbol: "BTCUSDT", interval: "1h", from: at("2026-12-01"), to: at("2026-12-21") });
  expect(site.asked).not.toContain("BTCUSDT-1h-2026-12.zip");
  expect(site.asked).toContain("BTCUSDT-1h-2026-12-01.zip");
});

test("today comes over REST and is not cached; yesterday too while its file is not out", async () => {
  const { site, rest, loader } = setup({
    rest: async (_symbol, _interval, day) => candlesOf(dayName(day)).filter((c) => c.t + 3_600_000 <= NOW),
  });
  site.add("BTCUSDT-1h-2026-12-21", hourly("2026-12-21"));
  const range = { symbol: "BTCUSDT", interval: "1h", from: at("2026-12-21"), to: NOW + DAY_MS } as const;
  const { rows, gaps } = await loader.klines(range);
  expect(gaps).toEqual([]);
  expect(rows).toHaveLength(24 + 24 + 7);
  expect(rest.mock.calls.map(([, , day]) => day).sort()).toEqual([at("2026-12-22"), at("2026-12-23")]);
  expect(site.asked).not.toContain("BTCUSDT-1h-2026-12-23.zip");
  expect(cached("BTCUSDT", "1h")).toEqual(["2026-12-21.csv"]);

  // once the file of the 22nd is out it is taken from the archive and kept
  site.add("BTCUSDT-1h-2026-12-22", hourly("2026-12-22"));
  rest.mockClear();
  expect((await loader.klines(range)).rows).toEqual(rows);
  expect(rest.mock.calls).toEqual([["BTCUSDT", "1h", at("2026-12-23")]]);
  expect(cached("BTCUSDT", "1h")).toEqual(["2026-12-21.csv", "2026-12-22.csv"]);
});

test("the range is half-open, to the candle", async () => {
  const { site, loader } = setup();
  site.add("BTCUSDT-1h-2026-12-10", hourly("2026-12-10"));
  const from = at("2026-12-10") + 5 * 3_600_000;
  const { rows } = await loader.klines({ symbol: "BTCUSDT", interval: "1h", from, to: from + 3 * 3_600_000 });
  expect(rows.map((c) => c.t)).toEqual([0, 1, 2].map((h) => from + h * 3_600_000));
});

test("a real day of metrics: in the order of time, though the file is not; no REST for days without one", async () => {
  const { site, rest, loader } = setup();
  site.addFixture("BTCUSDT-metrics-2026-12-21");
  const { rows, gaps } = await loader.metrics({ symbol: "BTCUSDT", from: at("2026-12-21"), to: NOW });
  expect(rows).toHaveLength(288);
  expect(rows[0]).toEqual({
    t: at("2026-12-21"), oi: 111423.821, oiUsdt: 5171703224.5687, topAccountsRatio: 2.69948171, topPositionsRatio: 1.957782,
    longShortRatio: 2.30034423, takerRatio: 1.255227,
  });
  expect(rows.every((m, i) => m.t === at("2026-12-21") + i * 300_000)).toBe(true);
  expect(gaps.map((g) => g.date)).toEqual(["2026-12-22", "2026-12-23"]);
  expect(rest).not.toHaveBeenCalled();
});

test("a metrics row is stamped with the end of its 5 minutes: its taker ratio is that of the candle before", async () => {
  const { site, loader } = setup();
  site.addFixture("BTCUSDT-metrics-2026-12-21");
  site.addFixture("BTCUSDT-1m-2026-12-21");
  const range = { symbol: "BTCUSDT", from: at("2026-12-21"), to: at("2026-12-22") };
  const [metrics, candles] = [await loader.metrics(range), await loader.klines({ ...range, interval: "1m" })];
  const errors = metrics.rows.slice(1).map((m) => {
    const before = candles.rows.filter((c) => c.t >= m.t - 300_000 && c.t < m.t);
    const buy = before.reduce((sum, c) => sum + c.takerBuyQv, 0);
    const sell = before.reduce((sum, c) => sum + c.qv, 0) - buy;
    return Math.abs(m.takerRatio! / (buy / sell) - 1);
  }).sort((a, b) => a - b);
  expect(errors[Math.floor(errors.length / 2)]).toBeLessThan(0.001);
});

test("a site that does not answer is an error, not a gap", async () => {
  const { loader } = setup();
  const range = { symbol: "BTCUSDT", interval: "1h", from: at("2026-12-10"), to: at("2026-12-11") } as const;
  const failing = (answer: () => Promise<Response>) => {
    const fetch = vi.fn(answer);
    return { fetch, loader: new ArchiveLoader({ cacheDir, fetch: fetch as typeof globalThis.fetch, sleep: async () => {}, restDays: noRest, now: () => NOW }) };
  };
  const down = failing(async () => { throw new TypeError("fetch failed"); });
  await expect(down.loader.klines(range)).rejects.toThrow("fetch failed");
  const blocked = failing(async () => new Response("", { status: 403 }));
  await expect(blocked.loader.klines(range)).rejects.toThrow("HTTP 403");
  expect(blocked.fetch).toHaveBeenCalledTimes(2); // the ZIP and its CHECKSUM, not asked for again
  await expect(loader.klines(range)).resolves.toMatchObject({ rows: [] }); // a 404 is a gap
});

test("a passing failure is retried", async () => {
  const { site } = setup();
  site.add("BTCUSDT-1h-2026-12-10", hourly("2026-12-10"));
  const failures = [503, 429, 500];
  const fetch = (async (url: string) => (failures.length > 0 ? new Response("", { status: failures.pop() }) : site.fetch(url))) as typeof globalThis.fetch;
  const loader = new ArchiveLoader({ cacheDir, fetch, sleep: async () => {}, restDays: noRest, now: () => NOW });
  expect((await loader.klines({ symbol: "BTCUSDT", interval: "1h", from: at("2026-12-10"), to: at("2026-12-11") })).rows).toHaveLength(24);
});

test("a damaged cached file is downloaded again", async () => {
  const { site, log, loader } = setup();
  site.add("BTCUSDT-1h-2026-12-10", hourly("2026-12-10"));
  mkdirSync(join(cacheDir, "BTCUSDT/1h"), { recursive: true });
  writeFileSync(join(cacheDir, "BTCUSDT/1h/2026-12-10.csv"), `${at("2026-12-10")},10,12,9`);
  expect((await loader.klines({ symbol: "BTCUSDT", interval: "1h", from: at("2026-12-10"), to: at("2026-12-11") })).rows).toHaveLength(24);
  expect(log.warn).toHaveBeenCalledOnce();
});

test("coins with other letters have encoded addresses, a slash after the site's address does no harm; a symbol that is a path is refused", async () => {
  const { loader } = setup();
  const urls: string[] = [];
  const fetch = (async (url: string) => { urls.push(url); return new Response("", { status: 404 }); }) as typeof globalThis.fetch;
  const range = { interval: "1h", from: at("2026-12-10"), to: at("2026-12-11") } as const;
  await new ArchiveLoader({ cacheDir, baseUrl: "https://archive.test/", fetch, restDays: noRest, now: () => NOW })
    .klines({ ...range, symbol: "龙虾USDT" });
  const name = encodeURIComponent("龙虾USDT");
  expect(urls[0]).toBe(`https://archive.test/data/futures/um/daily/klines/${name}/1h/${name}-1h-2026-12-10.zip`);
  await expect(loader.klines({ ...range, symbol: "../../etc" })).rejects.toThrow();
});
