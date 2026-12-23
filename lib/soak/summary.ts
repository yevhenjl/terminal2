/** One sample of the 24 h run (tickets 15 and 36, PRD §15): the page's JS heap and FPS, and the server's `/api/health`. */
export interface SoakSample {
  at: number;
  /** JS heap of the terminal tab with its Web Workers, MB (over CDP); null when the page or a worker could not be read. */
  tabHeapMb: number | null;
  /** The workers' part of `tabHeapMb` (the order book lives there); absent in the runs before M2, which left it out. */
  workerHeapMb?: number | null;
  /** Server RSS and heap, MB; null when `/api/health` did not answer. */
  serverRssMb: number | null;
  serverHeapMb: number | null;
  /** What V8 holds for that heap, its part for new objects, and buffers outside it, MB. Absent before 2026-12-23. */
  serverHeapTotalMb?: number | null;
  serverNewSpaceMb?: number | null;
  serverExternalMb?: number | null;
  /** Load average of the machine over the last minute: a busy one lowers the FPS. Absent before 2026-12-23. */
  load1?: number | null;
  /** Highest `X-MBX-USED-WEIGHT-1M` since the server started, and Binance's limit per minute. */
  peakUsedWeight1m: number | null;
  weightLimit1m: number | null;
  bans418: number | null;
  rateLimited429: number | null;
  healthStatus: string | null;
  /** p95 of the price latency the page shows (`data-latency-p95` of the connection indicator), ms. */
  priceLatencyP95Ms: number | null;
  /** Tab crashes since the run started (the run then opens the page again). */
  tabCrashes: number;
  /** Server WebSocket connections lost after data, summed over routes (`/api/health` `ws[].drops`); resets with the server. */
  wsDrops?: number | null;
  /** The server's clock offset against Binance and the round trip it came from, ms. */
  clockOffsetMs?: number | null;
  clockRttMs?: number | null;
  /** FPS of the chart while it is zoomed, measured now and then; null in the samples between. Absent before M2. */
  fps?: number | null;
  /** `data-book-status` of the chart: a run with a dead order book would prove nothing about M2. Absent before M2. */
  bookStatus?: string | null;
}

export interface SoakTargets {
  tabHeapMb: number;
  serverRssMb: number;
  /** Share of the Binance weight limit, 0…1. */
  weightFrac: number;
  /** Price latency from the event time `E` to the chart, ms. */
  priceLatencyMs: number;
  /** FPS of the chart with the order book strip, the heatmap and the Fib grid on. */
  fps: number;
}

/**
 * PRD §15 and ticket 15: tab < 300 MB, server ≤ 300 MB, REST weight ≤ 50%, no 418, price latency ≤ 1 s on a home
 * network (the user's decision of 2026-12-20; ≤ 300 ms is the target on a VPS near Binance, `--latency-target 300`),
 * chart ≥ 50 FPS (ticket 36).
 */
export const SOAK_TARGETS: SoakTargets = { tabHeapMb: 300, serverRssMb: 300, weightFrac: 0.5, priceLatencyMs: 1000, fps: 50 };
/** Price latency target on a VPS near Binance (PRD §15). */
export const VPS_PRICE_LATENCY_MS = 300;

/** What the run was asked for: a shorter run, a long gap (a sleeping laptop) or many misses are not a pass. */
export interface SoakPlan {
  hours: number;
  intervalSec: number;
}

/** Share of samples that may miss the tab or the server (a reload, a slow answer) before the run counts as broken. */
const MAX_MISSED_FRAC = 0.05;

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
  /** Longest pause between two samples, s: a laptop asleep freezes everything, and the wall clock runs on. */
  longestGapSec: number;
  tabCrashes: number;
  /** Server WebSocket drops during the run (counter increases, a server restart counted from zero). */
  wsDrops: number;
  /** Samples where `/api/health` said `degraded` (a WebSocket down, REST paused, clock off): for reading, not a check. */
  degradedSamples: number;
  max: { tabHeapMb: number | null; serverRssMb: number | null; peakWeightFrac: number | null };
  /** Mean of the first and the last hour, to see growth that stays under the cap. */
  tabHeapFirstHourMb: number | null;
  tabHeapLastHourMb: number | null;
  serverRssFirstHourMb: number | null;
  serverRssLastHourMb: number | null;
  /** Where the server's memory was in the sample with the highest RSS, MB; null when the run did not record it. */
  serverAtPeak: { rssMb: number; heapUsedMb: number | null; heapTotalMb: number; newSpaceMb: number | null; externalMb: number | null } | null;
  bans418: number;
  rateLimited429: number;
  /** Median and worst of the per-sample price latency p95, ms. */
  priceLatencyP95: { median: number; max: number } | null;
  /** Largest heap of the page's Web Workers, MB; null when the run did not read it. */
  workerHeapMaxMb: number | null;
  /** Median and worst of the FPS measurements, and how many there were. */
  fps: { median: number; min: number; count: number } | null;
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

/**
 * Verdict of a run against the targets; a run with no data for a check fails that check. With `plan`, the run
 * must also have lasted as long as asked, without long gaps, crashes or many missed samples.
 */
export function summarizeSoak(samples: SoakSample[], plan: SoakPlan | null = null, targets: SoakTargets = SOAK_TARGETS): SoakSummary {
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

  const fpsValues = numbers(sorted, (s) => s.fps ?? null);
  const fpsMedian = medianOf(fpsValues);

  let longestGapMs = 0;
  for (let i = 1; i < sorted.length; i++) longestGapMs = Math.max(longestGapMs, sorted[i].at - sorted[i - 1].at);
  const missedTab = sorted.filter((s) => s.tabHeapMb === null).length;
  const missedServer = sorted.filter((s) => s.serverRssMb === null).length;
  const tabCrashes = maxOf(sorted.map((s) => s.tabCrashes ?? 0)) ?? 0;
  const hours = round1((endedAt - startedAt) / HOUR);
  let wsDrops = 0;
  let lastDrops: number | null = null;
  for (const d of sorted.map((s) => s.wsDrops ?? null)) {
    if (d === null) continue;
    wsDrops += lastDrops === null ? d : d >= lastDrops ? d - lastDrops : d;
    lastDrops = d;
  }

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
    { name: "Падения вкладки", value: String(tabCrashes), target: "0", ok: tabCrashes === 0 },
  ];
  // the runs of M1 have neither: judged again, they keep their own set of checks
  if (sorted.some((s) => s.fps !== undefined)) {
    checks.push({
      name: "FPS графика (медиана по замерам)",
      value: fpsMedian === null ? "нет данных" : `${round1(fpsMedian)} (худший замер ${round1(Math.min(...fpsValues))}, замеров ${fpsValues.length})`,
      target: `≥ ${targets.fps}`,
      ok: fpsMedian !== null && fpsMedian >= targets.fps,
    });
  }
  if (sorted.some((s) => s.bookStatus !== undefined)) {
    const live = sorted.filter((s) => s.bookStatus === "live").length;
    checks.push({
      name: "Стакан работает", value: `${live} из ${sorted.length} замеров`,
      target: `≥ ${(1 - MAX_MISSED_FRAC) * 100}%`, ok: live >= sorted.length * (1 - MAX_MISSED_FRAC),
    });
  }
  if (plan) {
    const missedMax = Math.max(missedTab, missedServer);
    checks.push(
      // one sample interval of slack: the last sample lands up to one interval before the end
      { name: "Длительность", value: `${hours} ч`, target: `≥ ${plan.hours} ч`, ok: endedAt - startedAt >= plan.hours * HOUR - plan.intervalSec * 1000 },
      { name: "Самая длинная пауза между замерами", value: `${Math.round(longestGapMs / 1000)} с`, target: `≤ ${plan.intervalSec * 3} с`, ok: longestGapMs <= plan.intervalSec * 3000 },
      {
        name: "Замеры без ответа", value: `вкладка ${missedTab}, сервер ${missedServer} из ${sorted.length}`,
        target: `≤ ${MAX_MISSED_FRAC * 100}%`, ok: sorted.length > 0 && missedMax <= sorted.length * MAX_MISSED_FRAC,
      },
    );
  }

  return {
    startedAt,
    endedAt,
    hours,
    samples: sorted.length,
    missedTab,
    missedServer,
    longestGapSec: Math.round(longestGapMs / 1000),
    tabCrashes,
    wsDrops,
    degradedSamples: sorted.filter((s) => s.healthStatus === "degraded").length,
    max: { tabHeapMb: tabMax, serverRssMb: rssMax, peakWeightFrac: weightMax },
    tabHeapFirstHourMb: meanOf(numbers(firstHour, (s) => s.tabHeapMb)),
    tabHeapLastHourMb: meanOf(numbers(lastHour, (s) => s.tabHeapMb)),
    serverRssFirstHourMb: meanOf(numbers(firstHour, (s) => s.serverRssMb)),
    serverRssLastHourMb: meanOf(numbers(lastHour, (s) => s.serverRssMb)),
    serverAtPeak: serverAtPeak(sorted, rssMax),
    bans418,
    rateLimited429,
    priceLatencyP95: latencyMedian === null || latencyMax === null ? null : { median: latencyMedian, max: latencyMax },
    workerHeapMaxMb: maxOf(numbers(sorted, (s) => s.workerHeapMb ?? null)),
    fps: fpsMedian === null ? null : { median: round1(fpsMedian), min: round1(Math.min(...fpsValues)), count: fpsValues.length },
    checks,
    ok: checks.every((c) => c.ok),
  };
}

function serverAtPeak(samples: readonly SoakSample[], rssMax: number | null): SoakSummary["serverAtPeak"] {
  const s = samples.find((x) => x.serverRssMb !== null && x.serverRssMb === rssMax);
  if (!s || s.serverRssMb === null || s.serverHeapTotalMb == null) return null;
  return {
    rssMb: s.serverRssMb, heapUsedMb: s.serverHeapMb, heapTotalMb: s.serverHeapTotalMb,
    newSpaceMb: s.serverNewSpaceMb ?? null, externalMb: s.serverExternalMb ?? null,
  };
}

/** The summary as a short Markdown report. */
export function formatSoakReport(s: SoakSummary): string {
  const time = (ms: number) => new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";
  const mb = (x: number | null) => (x === null ? "—" : `${x} MB`);
  const p = s.serverAtPeak;
  return [
    `# Прогон терминала (${s.hours} ч): ${s.ok ? "пройден" : "НЕ пройден"}`,
    "",
    `${time(s.startedAt)} → ${time(s.endedAt)} (${s.hours} ч, ${s.samples} замеров; без ответа: вкладка ${s.missedTab}, сервер ${s.missedServer})`,
    "",
    "| Проверка | Значение | Цель | |",
    "| --- | --- | --- | --- |",
    ...s.checks.map((c) => `| ${c.name} | ${c.value} | ${c.target} | ${c.ok ? "✅" : "❌"} |`),
    "",
    `Вкладка, среднее за первый / последний час: ${mb(s.tabHeapFirstHourMb)} / ${mb(s.tabHeapLastHourMb)}.${s.workerHeapMaxMb === null ? "" : ` Из них Web Worker (стакан), максимум: ${mb(s.workerHeapMaxMb)}.`}`,
    `Сервер, среднее за первый / последний час: ${mb(s.serverRssFirstHourMb)} / ${mb(s.serverRssLastHourMb)}.`,
    ...(p === null ? [] : [`Сервер в пике ${mb(p.rssMb)}: JS heap ${mb(p.heapTotalMb)} (занято ${mb(p.heapUsedMb)}, место для новых объектов ${mb(p.newSpaceMb)}), буферы вне heap ${mb(p.externalMb)}.`]),
    `Ответов 429: ${s.rateLimited429}. Обрывов WebSocket сервера: ${s.wsDrops}. Замеров, где /api/health был degraded: ${s.degradedSamples}.`,
    "",
  ].join("\n");
}
