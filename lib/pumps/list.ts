import { DEFAULTS } from "@/config/defaults";
import { scoredZones } from "@/lib/levels/zones";
import { btcTie, findPumps } from "./detect";
import type { PumpLevel, PumpRow } from "./events";
import { pumpForecast, pumpState } from "./forecast";
import { DAY_MS, HOUR_MS, joinHours, type HourSeries } from "./series";

const CFG = DEFAULTS.pumps;

/** A row and the raw score it is ordered by. */
export interface RankedPump { row: PumpRow; score: number }

/** The nearest zone edges below and above the price, 4h and 1d together. A zone the price stands in is neither. */
export function nearestLevels(s: HourSeries, price: number, until: number): Pick<PumpRow, "support" | "resistance"> {
  const zones = ([["4h", 4 * HOUR_MS], ["1d", DAY_MS]] as const).flatMap(([tf, ms]) =>
    scoredZones(joinHours(s, ms, until).slice(-CFG.zones.bars), tf, until)
      .filter((z) => z.strength >= CFG.zones.minStrength).map((z) => ({ ...z, tf })));
  const level = (edge: number, z: (typeof zones)[number]): PumpLevel => ({ price: edge, pct: (edge / price - 1) * 100, tf: z.tf, strength: z.strength });
  const below = zones.filter((z) => z.hi < price).sort((a, b) => b.hi - a.hi)[0];
  const above = zones.filter((z) => z.lo > price).sort((a, b) => a.lo - b.lo)[0];
  return { support: below ? level(below.hi, below) : null, resistance: above ? level(above.lo, above) : null };
}

/** A thin coin may have no trade in the last hour: its price is then the last one of the day. */
function carryPrice({ o, h, l, c }: HourSeries): void {
  const t = c.length - 1;
  for (let i = t; i > t - 24 && i >= 0; i--) {
    if (!Number.isFinite(c[i])) continue;
    if (i < t) o[t] = h[t] = l[t] = c[t] = c[i];
    return;
  }
}

/** The row of one coin; null for a coin with fewer than `minPumps` pumps in the year or no price in the last hour. */
export function pumpRow(symbol: string, coin: HourSeries, btc: HourSeries): RankedPump | null {
  const { beta, corr } = btcTie(coin, btc);
  const pumps = findPumps(coin, btc, beta);
  carryPrice(coin);
  const price = coin.c[coin.c.length - 1];
  if (pumps.length < CFG.minPumps || !Number.isFinite(price)) return null;
  const bigPumps = pumps.filter((p) => p.risePct >= CFG.strongRisePct).length;
  const state = pumpState(coin, pumps);
  const forecast = pumpForecast(state);
  const hours = coin.c.length - coin.c.findIndex(Number.isFinite);
  const finite = (x: number) => (Number.isFinite(x) ? x : null);
  return {
    score: forecast?.score ?? -Infinity,
    row: {
      symbol, strong: bigPumps >= CFG.minPumps && corr !== null && corr < CFG.strongMaxCorr,
      pumpShare: forecast?.pumpShare ?? null, dumpShare: forecast?.dumpShare ?? null, calm: state.calm,
      pumps: pumps.length, bigPumps, corr, sincePumpDays: (coin.c.length - 1 - pumps[pumps.length - 1].hit) / 24,
      change7dPct: finite(Math.expm1(state.ret7) * 100), volumeGrowth: hours >= CFG.growthDays * 24 ? finite(Math.exp(state.features.futDrift)) : null,
      quoteVolume24h: state.quoteVolume24h, price, ...nearestLevels(coin, price, coin.t0 + coin.c.length * HOUR_MS), unlock: null,
    },
  };
}

/** Strong and independent coins first, then the rest; inside a group by the share of pumps, ties by the raw score. */
export function orderPumps(list: readonly RankedPump[]): PumpRow[] {
  return [...list].sort((a, b) =>
    Number(b.row.strong) - Number(a.row.strong) || (b.row.pumpShare ?? -1) - (a.row.pumpShare ?? -1)
    || (b.score === a.score ? a.row.symbol.localeCompare(b.row.symbol) : b.score - a.score)).map(({ row }) => row);
}
