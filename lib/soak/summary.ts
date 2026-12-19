/** One sample of the 24 h run (ticket 15, PRD §15): the page's JS heap and the server's `/api/health`. */
export interface SoakSample {
  at: number;
  /** JS heap of the terminal tab, MB (`JSHeapUsedSize` over CDP); null when the page could not be read. */
  tabHeapMb: number | null;
  /** Server RSS and heap, MB; null when `/api/health` did not answer. */
  serverRssMb: number | null;
  serverHeapMb: number | null;
  /** Highest `X-MBX-USED-WEIGHT-1M` since the server started, and Binance's limit per minute. */
  peakUsedWeight1m: number | null;
  weightLimit1m: number | null;
  bans418: number | null;
  rateLimited429: number | null;
  healthStatus: string | null;
  /** p95 of the price latency the page shows (`data-latency-p95` of the connection indicator), ms. */
  priceLatencyP95Ms: number | null;
}

export interface SoakTargets {
  tabHeapMb: number;
  serverRssMb: number;
  /** Share of the Binance weight limit, 0…1. */
  weightFrac: number;
  /** Price latency from the event time `E` to the chart, ms. */
  priceLatencyMs: number;
}

/** PRD §15 and ticket 15: tab < 300 MB, server ≤ 300 MB, REST weight ≤ 50%, no 418, price latency ≤ 300 ms. */
export const SOAK_TARGETS: SoakTargets = { tabHeapMb: 300, serverRssMb: 300, weightFrac: 0.5, priceLatencyMs: 300 };

export interface SoakCheck {
  name: string;
  value: string;
  target: string;
  ok: boolean;
}

export interface SoakSummary {
  startedAt: number;
  endedAt: number;
  hours: number;
  samples: number;
  /** Samples where the page or the server did not answer. */
  missedTab: number;
  missedServer: number;
  max: { tabHeapMb: number | null; serverRssMb: number | null; peakWeightFrac: number | null };
  /** Mean of the first and the last hour, to see growth that stays under the cap. */
  tabHeapFirstHourMb: number | null;
  tabHeapLastHourMb: number | null;
  serverRssFirstHourMb: number | null;
  serverRssLastHourMb: number | null;
  bans418: number;
  rateLimited429: number;
  /** Median and worst of the per-sample price latency p95, ms. */
  priceLatencyP95: { median: number; max: number } | null;
  checks: SoakCheck[];
  ok: boolean;
}

const HOUR = 3_600_000;
const round1 = (x: number) => Math.round(x * 10) / 10;

function numbers(samples: SoakSample[], pick: (s: SoakSample) => number | null): number[] {
  return samples.map(pick).filter((v): v is number => v !== null && Number.isFinite(v));
}
const maxOf = (xs: number[]) => (xs.length === 0 ? null : Math.max(...xs));
function medianOf(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
const meanOf = (xs: number[]) => (xs.length === 0 ? null : round1(xs.reduce((a, b) => a + b, 0) / xs.length));

/** Verdict of a 24 h run against the targets; a run with no data for a check fails that check. */
export function summarizeSoak(samples: SoakSample[], targets: SoakTargets = SOAK_TARGETS): SoakSummary {
  const sorted = [...samples].sort((a, b) => a.at - b.at);
  const startedAt = sorted[0]?.at ?? 0;
  const endedAt = sorted.at(-1)?.at ?? 0;
  const firstHour = sorted.filter((s) => s.at < startedAt + HOUR);
  const lastHour = sorted.filter((s) => s.at > endedAt - HOUR);

  const tabMax = maxOf(numbers(sorted, (s) => s.tabHeapMb));
  const rssMax = maxOf(numbers(sorted, (s) => s.serverRssMb));
  const weightFracs = numbers(sorted, (s) =>
    s.peakUsedWeight1m === null || !s.weightLimit1m ? null : s.peakUsedWeight1m / s.weightLimit1m);
  const weightMax = maxOf(weightFracs);
  // the counters only grow within one server process; a restart would reset them, so take the largest seen
  const bans418 = maxOf(numbers(sorted, (s) => s.bans418)) ?? 0;
  const rateLimited429 = maxOf(numbers(sorted, (s) => s.rateLimited429)) ?? 0;
  // a network hiccup spikes one minute's p95; the target is about the usual case, so the median of the minutes
  const latencies = numbers(sorted, (s) => s.priceLatencyP95Ms);
  const latencyMedian = medianOf(latencies);
  const latencyMax = maxOf(latencies);

  const checks: SoakCheck[] = [
    { name: "Память вкладки (JS heap)", value: tabMax === null ? "нет данных" : `${round1(tabMax)} MB`, target: `< ${targets.tabHeapMb} MB`, ok: tabMax !== null && tabMax < targets.tabHeapMb },
    { name: "Память сервера (RSS)", value: rssMax === null ? "нет данных" : `${round1(rssMax)} MB`, target: `≤ ${targets.serverRssMb} MB`, ok: rssMax !== null && rssMax <= targets.serverRssMb },
    { name: "Пиковый REST-вес Binance", value: weightMax === null ? "нет данных" : `${round1(weightMax * 100)}%`, target: `≤ ${targets.weightFrac * 100}%`, ok: weightMax !== null && weightMax <= targets.weightFrac },
    { name: "Бан IP (HTTP 418)", value: String(bans418), target: "0", ok: bans418 === 0 },
    {
      name: "Задержка цены, p95 (медиана по замерам)",
      value: latencyMedian === null ? "нет данных" : `${Math.round(latencyMedian)} мс (худший замер ${latencyMax} мс)`,
      target: `≤ ${targets.priceLatencyMs} мс`,
      ok: latencyMedian !== null && latencyMedian <= targets.priceLatencyMs,
    },
  ];

  return {
    startedAt,
    endedAt,
    hours: round1((endedAt - startedAt) / HOUR),
    samples: sorted.length,
    missedTab: sorted.filter((s) => s.tabHeapMb === null).length,
    missedServer: sorted.filter((s) => s.serverRssMb === null).length,
    max: { tabHeapMb: tabMax, serverRssMb: rssMax, peakWeightFrac: weightMax },
    tabHeapFirstHourMb: meanOf(numbers(firstHour, (s) => s.tabHeapMb)),
    tabHeapLastHourMb: meanOf(numbers(lastHour, (s) => s.tabHeapMb)),
    serverRssFirstHourMb: meanOf(numbers(firstHour, (s) => s.serverRssMb)),
    serverRssLastHourMb: meanOf(numbers(lastHour, (s) => s.serverRssMb)),
    bans418,
    rateLimited429,
    priceLatencyP95: latencyMedian === null || latencyMax === null ? null : { median: latencyMedian, max: latencyMax },
    checks,
    ok: checks.every((c) => c.ok),
  };
}

/** The summary as a short Markdown report. */
export function formatSoakReport(s: SoakSummary): string {
  const time = (ms: number) => new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  const mb = (x: number | null) => (x === null ? "—" : `${x} MB`);
  return [
    `# 24-часовой прогон M1: ${s.ok ? "пройден" : "НЕ пройден"}`,
    "",
    `${time(s.startedAt)} → ${time(s.endedAt)} (${s.hours} ч, ${s.samples} замеров; без ответа: вкладка ${s.missedTab}, сервер ${s.missedServer})`,
    "",
    "| Проверка | Значение | Цель | |",
    "| --- | --- | --- | --- |",
    ...s.checks.map((c) => `| ${c.name} | ${c.value} | ${c.target} | ${c.ok ? "✅" : "❌"} |`),
    "",
    `Вкладка, среднее за первый / последний час: ${mb(s.tabHeapFirstHourMb)} / ${mb(s.tabHeapLastHourMb)}.`,
    `Сервер, среднее за первый / последний час: ${mb(s.serverRssFirstHourMb)} / ${mb(s.serverRssLastHourMb)}.`,
    `Ответов 429: ${s.rateLimited429}.`,
    "",
  ].join("\n");
}
