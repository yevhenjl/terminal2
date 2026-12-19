import { describe, expect, test } from "vitest";
import { formatSoakReport, summarizeSoak, type SoakSample } from "./summary";

const HOUR = 3_600_000;
const sample = (at: number, over: Partial<SoakSample> = {}): SoakSample => ({
  at, tabHeapMb: 80, serverRssMb: 210, serverHeapMb: 90, peakUsedWeight1m: 439, weightLimit1m: 2400,
  bans418: 0, rateLimited429: 0, healthStatus: "ok", priceLatencyP95Ms: 120, ...over,
});

describe("summarizeSoak (ticket 15: 24 h run)", () => {
  test("a quiet day passes every check", () => {
    const samples = Array.from({ length: 25 }, (_, i) => sample(i * HOUR));
    const s = summarizeSoak(samples);
    expect(s.ok).toBe(true);
    expect(s.hours).toBe(24);
    expect(s.max).toEqual({ tabHeapMb: 80, serverRssMb: 210, peakWeightFrac: 439 / 2400 });
    expect(s.checks.map((c) => c.ok)).toEqual([true, true, true, true, true]);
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
    // one slow minute out of three does not fail the latency; a slow majority does
    const latency = (xs: number[]) => summarizeSoak(xs.map((x, i) => sample(i * HOUR, { priceLatencyP95Ms: x }))).checks[4];
    expect(latency([100, 2000, 120])).toMatchObject({ ok: true, value: "120 мс (худший замер 2000 мс)" });
    expect(latency([100, 400, 500])).toMatchObject({ ok: false });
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

  test("first and last hour means show growth under the cap", () => {
    const samples = Array.from({ length: 49 }, (_, i) => sample(i * HOUR / 2, { tabHeapMb: 60 + i }));
    const s = summarizeSoak(samples);
    expect(s.tabHeapFirstHourMb).toBe(60.5); // 0 and 30 min
    expect(s.tabHeapLastHourMb).toBe(107.5); // 23.5 h and 24 h
  });

  test("the report names the verdict and every check", () => {
    const report = formatSoakReport(summarizeSoak([sample(0), sample(HOUR, { bans418: 1 })]));
    expect(report).toContain("НЕ пройден");
    expect(report).toContain("| Бан IP (HTTP 418) | 1 | 0 | ❌ |");
    expect(report).toContain("18.3%");
  });
});
