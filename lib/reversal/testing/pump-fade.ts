import fixture from "@/fixtures/reversal-pump-fade.json";
import type { Candle } from "@/lib/types";

export const MIN = 60_000;
/** Minute 0 of the pump, on a 5m, 15m and 1h boundary. */
export const PUMP_AT = fixture.startT;

type Row = [o: number, h: number, l: number, c: number, qvK: number, buyShare: number];
const rows = fixture.minutes as Row[];

/**
 * Before minute 0 the price goes between 100 and 100.60 and back in half an hour, 4 cents a minute, with 5 cents of
 * wick: every 5m candle has a range of 0.30, a turnover of 100 000 USDT, and half of it taker buys.
 */
function calm(i: number): Row {
  const at = (m: number) => 100 + 0.04 * (15 - Math.abs(15 - mod(m, 30)));
  const [o, c] = [cents(at(i)), cents(at(i + 1))];
  return [o, cents(Math.max(o, c) + 0.05), cents(Math.min(o, c) - 0.05), c, 20, 0.5];
}

export interface Shape {
  /** The same as a drop: every price mirrored at 100, the takers sell instead. */
  down?: boolean;
  /** Minutes that stand in for those of the fixture, by their number. */
  replace?: Record<number, Row>;
}

const mod = (x: number, n: number) => ((x % n) + n) % n;
const cents = (x: number) => Math.round(x * 100) / 100;

/** One closed 1m candle; past the end of the fixture its last price stays. */
function minuteCandle(t: number, { down, replace }: Shape): Candle {
  const i = Math.round((t - PUMP_AT) / MIN);
  const last = rows.at(-1)!;
  const [o, h, l, c, qvK, share] = i < 0 ? calm(i) : (replace?.[i] ?? rows[i] ?? [last[3], last[3], last[3], last[3], 20, 0.5]);
  const p = (x: number) => (down ? cents(200 - x) : x);
  const qv = qvK * 1000;
  return {
    t, o: p(o), h: down ? p(l) : h, l: down ? p(h) : l, c: p(c), v: qv / 100, qv, takerBuyQv: qv * (down ? 1 - share : share),
    trades: 100, closed: true,
  };
}

/** The candle of a minute as it stood `part` of the way through: to one extreme, to the other, to the close. */
function formingMinute(k: Candle, part: number): Candle {
  const [first, second] = k.c >= k.o ? [k.l, k.h] : [k.h, k.l];
  const path: [number, number][] = [[0, k.o], [0.2, first], [0.7, second], [1, k.c]];
  const i = Math.max(1, path.findIndex(([at]) => part <= at));
  const [[fromAt, from], [toAt, to]] = [path[i - 1], path[i]];
  const c = cents(from + ((to - from) * (part - fromAt)) / (toAt - fromAt));
  const seen = [...path.slice(0, i).map(([, price]) => price), c];
  return { ...k, h: Math.max(...seen), l: Math.min(...seen), c, v: k.v * part, qv: k.qv * part, takerBuyQv: k.takerBuyQv * part, closed: false };
}

function sum(t: number, parts: readonly Candle[], closed: boolean): Candle {
  const add = (f: (k: Candle) => number) => parts.reduce((s, k) => s + f(k), 0);
  return {
    t, o: parts[0].o, h: Math.max(...parts.map((k) => k.h)), l: Math.min(...parts.map((k) => k.l)), c: parts.at(-1)!.c,
    v: add((k) => k.v), qv: add((k) => k.qv), takerBuyQv: add((k) => k.takerBuyQv), trades: add((k) => k.trades), closed,
  };
}

const FIXTURE: Shape = {};
/** The closed candles last made for each shape and timeframe: a test asks for the same ones every second. */
const memo = new WeakMap<Shape, Map<string, { formingT: number; closed: Candle[] }>>();

/** `limit` closed candles of so many minutes at `now`, and the one that is forming (null in its first instant). */
export function candlesAt(now: number, minutes: number, limit: number, shape: Shape = FIXTURE): { closed: Candle[]; forming: Candle | null } {
  const step = minutes * MIN;
  const formingT = Math.floor(now / step) * step;
  const upTo = (t: number, end: number) => {
    const parts: Candle[] = [];
    for (let m = t; m < end; m += MIN) parts.push(m + MIN <= now ? minuteCandle(m, shape) : formingMinute(minuteCandle(m, shape), (now - m) / MIN));
    return parts;
  };
  const made = memo.get(shape) ?? new Map<string, { formingT: number; closed: Candle[] }>();
  memo.set(shape, made);
  const key = `${minutes}:${limit}`;
  let closed = made.get(key)?.closed;
  if (!closed || made.get(key)!.formingT !== formingT) {
    closed = Array.from({ length: limit }, (_, i) => {
      const t = formingT - (limit - i) * step;
      return sum(t, upTo(t, t + step), true);
    });
    made.set(key, { formingT, closed });
  }
  return { closed, forming: now > formingT ? sum(formingT, upTo(formingT, now), false) : null };
}

/** The price at `now`. */
export const priceAt = (now: number, shape: Shape = FIXTURE): number => {
  const { closed, forming } = candlesAt(now, 1, 1, shape);
  return (forming ?? closed[0]).c;
};
