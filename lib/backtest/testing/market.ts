import type { Candle } from "@/lib/types";

export const MIN_MS = 60_000;
export const HOUR_MS = 60 * MIN_MS;

/** A repeatable stream of numbers in [0; 1) (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * `count` 1m candles from `from`: a price held in a range around 100 that is pushed out of it now and then, with volume,
 * so that Breakouts of every state and Impulses come up. The first `calm` minutes stay in the middle of the range.
 */
export function madeUpMinutes(from: number, count: number, seed: number, calm = 0): Candle[] {
  const random = seeded(seed);
  const cents = (x: number) => Math.round(x * 100) / 100;
  let price = 100;
  let center = 100;
  let push = 0; // minutes left of a push, signed
  let size = 0;
  return Array.from({ length: count }, (_, i) => {
    if (i >= calm && push === 0 && random() < 0.012) {
      push = (random() < 0.5 ? -1 : 1) * (3 + Math.floor(random() * 25));
      size = random() < 0.2 ? 1.6 : 0.12 + random() * 0.25;
    }
    const o = price;
    const drift = push === 0 ? (center - price) * 0.08 : Math.sign(push) * size;
    const c = cents(Math.max(1, o + drift + (random() - 0.5) * 0.24));
    const h = cents(Math.max(o, c) + random() * 0.12);
    const l = cents(Math.min(o, c) - random() * 0.12);
    const qv = Math.round((push === 0 ? 30_000 : 150_000) * (0.5 + random()));
    if (push !== 0) {
      push -= Math.sign(push);
      if (push === 0) center = random() < 0.5 ? c : center;
    }
    price = c;
    return { t: from + i * MIN_MS, o, h, l, c, v: Math.round(qv / c), qv, takerBuyQv: Math.round(qv * (0.3 + 0.4 * random())), trades: 100, closed: true };
  });
}

/** Closed candles of `tf` from 1m ones, by definition: first open, highest, lowest, last close, sums. */
export function aggregate(minutes: readonly Candle[], tfMs: number): Candle[] {
  const groups = new Map<number, Candle[]>();
  for (const m of minutes) {
    const t = Math.floor(m.t / tfMs) * tfMs;
    groups.set(t, [...(groups.get(t) ?? []), m]);
  }
  const sum = (list: Candle[], key: "v" | "qv" | "takerBuyQv" | "trades") => list.reduce((a, m) => a + m[key], 0);
  return [...groups].map(([t, list]) => ({
    t, o: list[0].o, h: Math.max(...list.map((m) => m.h)), l: Math.min(...list.map((m) => m.l)), c: list.at(-1)!.c,
    v: sum(list, "v"), qv: sum(list, "qv"), takerBuyQv: sum(list, "takerBuyQv"), trades: sum(list, "trades"), closed: true,
  }));
}

/** `count` 1d candles before `until`: the price goes between 92 and about 100.6 and back every 8 days, so strong zones stand at both ends. */
export function dailySwings(until: number, count = 80): Candle[] {
  const day = 24 * HOUR_MS;
  const price = (i: number) => 96.3 + 4.2 * Math.cos((i * Math.PI) / 4);
  return Array.from({ length: count }, (_, i) => {
    const o = price(i - 1);
    const c = price(i);
    return { t: Math.floor(until / day) * day - (count - i) * day, o, h: Math.max(o, c) + 0.1 + 0.05 * (i % 3), l: Math.min(o, c) - 0.1, c, v: 1e6, qv: 1e8, takerBuyQv: 5e7, trades: 1e5, closed: true };
  });
}
