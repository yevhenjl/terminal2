import { DEFAULTS } from "@/config/defaults";
import { HOUR_MS, type HourSeries } from "./series";

const CFG = DEFAULTS.pumps;

export interface Pump {
  /** Hours on the grid of the series: the low it began from, the hour it became a pump, its high. */
  start: number;
  hit: number;
  peak: number;
  risePct: number;
}

/** How the coin's daily returns follow BTC's (closes of UTC days); nulls below 21 days in common. Both series share one grid. */
export function btcTie(coin: HourSeries, btc: HourSeries): { beta: number | null; corr: number | null } {
  const xs: number[] = [];
  const ys: number[] = [];
  const first = ((23 - Math.floor(coin.t0 / HOUR_MS)) % 24 + 24) % 24; // the 23:00 candle closes the day
  for (let i = first + 24; i < coin.c.length; i += 24) {
    const y = Math.log(coin.c[i] / coin.c[i - 24]);
    const x = Math.log(btc.c[i] / btc.c[i - 24]);
    if (Number.isFinite(x) && Number.isFinite(y)) { xs.push(x); ys.push(y); }
  }
  const n = xs.length;
  if (n <= 20) return { beta: null, corr: null };
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let xx = 0, yy = 0, xy = 0;
  for (let i = 0; i < n; i++) {
    xx += (xs[i] - mx) ** 2;
    yy += (ys[i] - my) ** 2;
    xy += (xs[i] - mx) * (ys[i] - my);
  }
  return xx > 0 && yy > 0 ? { beta: xy / xx, corr: xy / Math.sqrt(xx * yy) } : { beta: null, corr: null };
}

/**
 * The pumps of one coin (PRD §10.10), oldest first: a rise of `minRise` from the lowest low of the last `windowH` hours, at least
 * `minExcess` of it beyond beta × BTC over the same hours. The next one can begin only after this one is over.
 */
export function findPumps(coin: HourSeries, btc: HourSeries, beta: number | null): Pump[] {
  const { h, l, c, q } = coin;
  const n = c.length;
  const b = Math.min(CFG.betaRange[1], Math.max(CFG.betaRange[0], beta ?? 1));
  const first = c.findIndex(Number.isFinite);
  if (first < 0) return [];
  const turnover = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) turnover[i + 1] = turnover[i] + q[i];
  const out: Pump[] = [];
  const lows: number[] = []; // hours with rising lows: the first is the lowest of the window
  let head = 0;
  let free = first;
  let pushed = first;
  for (let i = first; i < n; i++) {
    for (; pushed <= i; pushed++) {
      if (!Number.isFinite(l[pushed])) continue;
      while (lows.length > head && l[lows[lows.length - 1]] > l[pushed]) lows.pop();
      lows.push(pushed);
    }
    while (head < lows.length && lows[head] < Math.max(free, i - CFG.windowH + 1)) head++;
    if (i < first + 24 || !Number.isFinite(c[i]) || head >= lows.length) continue;
    const start = lows[head];
    const rise = h[i] / l[start] - 1;
    if (start >= i || rise < CFG.minRise) continue;
    const market = c.length === btc.c.length ? btc.c[i] / btc.c[Math.max(start - 1, 0)] - 1 : NaN;
    if (!(rise - b * market >= CFG.minExcess)) continue;
    if (turnover[i + 1] - turnover[Math.max(0, i - 23)] < CFG.minQuoteVol24h) continue;
    let peak = i;
    let end = i + 1;
    for (; end < n; end++) {
      if (Number.isFinite(h[end])) {
        if (h[end] > h[peak]) peak = end;
        if ((h[peak] - c[end]) / (h[peak] - l[start]) >= CFG.giveBack) break;
      }
      if (end - peak > CFG.quietH) break;
    }
    out.push({ start, hit: i, peak, risePct: (h[peak] / l[start] - 1) * 100 });
    free = end;
    i = end; // the scan goes on with the hour after the end
  }
  return out;
}
