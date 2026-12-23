import { describe, expect, test } from "vitest";
import { formatSoakReport, SOAK_TARGETS, summarizeSoak, VPS_PRICE_LATENCY_MS, type SoakSample } from "./summary";

const HOUR = 3_600_000;
const sample = (at: number, over: Partial<SoakSample> = {}): SoakSample => ({
  at, tabHeapMb: 80, serverRssMb: 210, serverHeapMb: 90, peakUsedWeight1m: 439, weightLimit1m: 2400,
  bans418: 0, rateLimited429: 0, healthStatus: "ok", priceLatencyP95Ms: 120, tabCrashes: 0, ...over,
});

describe("summarizeSoak (ticket 15: 24 h run)", () => {
  test("a quiet day passes every check", () => {
    const samples = Array.from({ length: 25 }, (_, i) => sample(i * HOUR));
    const s = summarizeSoak(samples);
    expect(s.ok).toBe(true);
    expect(s.hours).toBe(24);
    expect(s.max).toEqual({ tabHeapMb: 80, serverRssMb: 210, peakWeightFrac: 439 / 2400 });
    expect(s.checks.map((c) => c.ok)).toEqual([true, true, true, true, true, true]);
    expect(s.priceLatencyP95).toEqual({ median: 120, max: 120 });
  });

  test("each target fails on its own", () => {
    const fail = (over: Partial<SoakSample>) =>
      summarizeSoak([sample(0), sample(HOUR, over)]).checks.filter((c) => !c.ok).map((c) => c.name);
    expect(fail({ tabHeapMb: 300 })).toEqual(["Память вкладки (JS heap)"]);
    expect(fail({ serverRssMb: 301 })).toEqual(["Память сервера (RSS)"]);
    expect(fail({ serverRssMb: 300 })).toEqual([]);
    expect(fail({ peakUsedWeight1m: 1201 })).toEqual(["Пиковый REST-вес Binance"]);
    expect(fail({ bans418: 1 })).toEqual(["Бан IP (HTTP 418)"]);
    expect(fail({ tabCrashes: 1 })).toEqual(["Падения вкладки"]);
    // one slow minute out of three does not fail the latency; a slow majority does
    const latency = (xs: number[]) => summarizeSoak(xs.map((x, i) => sample(i * HOUR, { priceLatencyP95Ms: x }))).checks[4];
    expect(latency([100, 2000, 120])).toMatchObject({ ok: true, value: "120 мс (худший замер 2000 мс)" });
    expect(latency([100, 1100, 1200])).toMatchObject({ ok: false });
    // home target 1 s by default; 300 ms on a VPS
    expect(latency([700, 800, 900])).toMatchObject({ ok: true, target: "≤ 1000 мс" });
    const vps = summarizeSoak([700, 800, 900].map((x, i) => sample(i * HOUR, { priceLatencyP95Ms: x })), null, { ...SOAK_TARGETS, priceLatencyMs: VPS_PRICE_LATENCY_MS });
    expect(vps.checks[4]).toMatchObject({ ok: false, target: "≤ 300 мс" });
  });

  test("missed samples are counted and skipped; a check with no data at all fails", () => {
    const s = summarizeSoak([sample(0, { tabHeapMb: null }), sample(HOUR, { serverRssMb: null, peakUsedWeight1m: null })]);
    expect(s.missedTab).toBe(1);
    expect(s.missedServer).toBe(1);
    expect(s.max.tabHeapMb).toBe(80);
    expect(s.max.serverRssMb).toBe(210);
    const none = summarizeSoak([sample(0, { tabHeapMb: null })]);
    expect(none.checks[0]).toMatchObject({ value: "нет данных", ok: false });
  });

  test("with a plan: too short, a long gap or many misses fail the run", () => {
    const plan = { hours: 24, intervalSec: 60 };
    const minutes = (n: number, over: (i: number) => Partial<SoakSample> = () => ({})) =>
      Array.from({ length: n + 1 }, (_, i) => sample(i * 60_000, over(i)));
    const failed = (samples: SoakSample[]) => summarizeSoak(samples, plan).checks.filter((c) => !c.ok).map((c) => c.name);
    expect(failed(minutes(24 * 60))).toEqual([]);
    expect(failed(minutes(24 * 60 - 1))).toEqual([]); // one interval short: still the whole run
    expect(failed(minutes(10))).toEqual(["Длительность"]);
    const asleep = minutes(24 * 60).filter((s) => s.at < 3 * HOUR || s.at > 5 * HOUR);
    expect(failed(asleep)).toEqual(["Самая длинная пауза между замерами"]);
    expect(failed(minutes(24 * 60, (i) => (i % 10 === 0 ? { serverRssMb: null } : {})))).toEqual(["Замеры без ответа"]);
    // without a plan the run is judged on the targets alone
    expect(summarizeSoak(minutes(10)).ok).toBe(true);
  });

  test("first and last hour means show growth under the cap", () => {
    const samples = Array.from({ length: 49 }, (_, i) => sample(i * HOUR / 2, { tabHeapMb: 60 + i }));
    const s = summarizeSoak(samples);
    expect(s.tabHeapFirstHourMb).toBe(60.5); // 0 and 30 min
    expect(s.tabHeapLastHourMb).toBe(107.5); // 23.5 h and 24 h
  });

  test("WebSocket drops add up the counter's increases, a server restart starting it from zero", () => {
    const drops = [0, 2, 2, null, 5, 1, 3];
    const s = summarizeSoak(drops.map((d, i) => sample(i * 60_000, { wsDrops: d })));
    expect(s.wsDrops).toBe(2 + 3 + 1 + 2);
    expect(formatSoakReport(s)).toContain("Обрывов WebSocket сервера: 8.");
  });

  test("the report names the verdict and every check", () => {
    const report = formatSoakReport(summarizeSoak([sample(0), sample(HOUR, { bans418: 1 })]));
    expect(report).toContain("# Прогон терминала (1 ч): НЕ пройден");
    expect(report).toContain("| Бан IP (HTTP 418) | 1 | 0 | ❌ |");
    expect(report).toContain("18.3%");
  });

  test("M2 (ticket 36): the chart's FPS and a live order book are checked in the runs that measured them", () => {
    const names = (samples: SoakSample[]) => summarizeSoak(samples).checks.filter((c) => !c.ok).map((c) => c.name);
    const run = (over: (i: number) => Partial<SoakSample>) => Array.from({ length: 40 }, (_, i) => sample(i * 60_000, over(i)));
    // FPS is measured every tenth sample only; one slow measurement does not fail the run, a slow half does
    const fps = (xs: number[]) => run((i) => ({ bookStatus: "live", fps: i % 10 === 0 ? xs[i / 10] : null }));
    expect(names(fps([60, 30, 58, 59]))).toEqual([]);
    expect(summarizeSoak(fps([60, 30, 58, 59])).fps).toEqual({ median: 58.5, min: 30, count: 4 });
    expect(names(fps([40, 30, 58, 45]))).toEqual(["FPS графика (медиана по замерам)"]);
    expect(names(run(() => ({ bookStatus: "live", fps: null })))).toEqual(["FPS графика (медиана по замерам)"]);
    // two samples of forty without a live book are the 5% a reload or a network drop may cost, four are not
    const book = (dead: number) => run((i) => ({ fps: 60, bookStatus: i < dead ? "syncing" : "live" }));
    expect(names(book(2))).toEqual([]);
    expect(names(book(4))).toEqual(["Стакан работает"]);
    // a run of M1 has neither field and is judged as before
    expect(summarizeSoak(run(() => ({}))).checks).toHaveLength(6);
  });

  test("the workers' share of the tab's memory is in the report", () => {
    const s = summarizeSoak([sample(0, { workerHeapMb: 12.5 }), sample(HOUR, { workerHeapMb: 20 })]);
    expect(formatSoakReport(s)).toContain("Web Worker (стакан), максимум: 20 MB");
    expect(formatSoakReport(summarizeSoak([sample(0)]))).not.toContain("Web Worker");
  });

  test("the report shows where the server's memory was at its peak, for runs that recorded it", () => {
    const parts = { serverHeapTotalMb: 180, serverNewSpaceMb: 64, serverExternalMb: 5 };
    const s = summarizeSoak([sample(0, parts), sample(HOUR, { ...parts, serverRssMb: 317, serverHeapTotalMb: 220 })]);
    expect(s.serverAtPeak).toEqual({ rssMb: 317, heapUsedMb: 90, heapTotalMb: 220, newSpaceMb: 64, externalMb: 5 });
    expect(formatSoakReport(s)).toContain("Сервер в пике 317 MB: JS heap 220 MB (занято 90 MB, место для новых объектов 64 MB), буферы вне heap 5 MB.");
    const before = summarizeSoak([sample(0)]);
    expect(before.serverAtPeak).toBeNull();
    expect(formatSoakReport(before)).not.toContain("в пике");
  });
});
