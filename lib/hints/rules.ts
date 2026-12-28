import { DEFAULTS } from "@/config/defaults";
import type { VanishedWall } from "@/lib/book/pull-watch";
import type { Wall } from "@/lib/book/walls";
import { tfMs } from "@/lib/chart/countdown";
import { inZone } from "@/lib/fib/levels";
import { rvol } from "@/lib/indicators/core";
import { cvdDivergence } from "@/lib/indicators/delta";
import { choppiness, efficiencyRatio } from "@/lib/indicators/scalp";
import { linePrice } from "@/lib/levels/sloping";
import { isInside, isSwept, type SweepLevel } from "@/lib/levels/sweep";
import type { Candle, Hint, Settings, Severity, Side, TF } from "@/lib/types";
import { closedTail, type ChartReading } from "./chart-reading";
import type { SpreadReading } from "./spread-watch";
import { hintText } from "./texts";

const CFG = DEFAULTS.hints;

/** The numbers of a Hint. `candle`: open time of the candle it speaks of, where its marker goes. */
export type HintPayload = Hint["payload"];

/**
 * A standalone hint rule (PRD §11.2). `evaluate` is pure: the numbers for the text while the condition holds, else
 * null. `ctx.active` tells whether it held at the previous evaluation, for the hysteresis (`above`), and `ctx.held` with
 * what payload.
 */
export interface HintRule<Ctx> {
  id: HintRuleId;
  severity: Severity;
  /** Seconds before the same Hint of the same symbol and timeframe may repeat; 0 = once each time the condition appears. */
  cooldownSec: number;
  /** The cooldown in candles of the timeframe it is evaluated on, in place of `cooldownSec`. */
  cooldownBars?: number;
  /** The Hint is about entering the condition: it does not repeat while the condition goes on. */
  oncePerRun?: boolean;
  /** Whether the condition has clearly been left since `raisedAt` (exchange time): the Hint comes again only after that, besides the cooldown. */
  left?: (ctx: Ctx, raisedAt: number) => boolean;
  /**
   * For a rule with a cooldown per level (H21, H22): the context narrowed to each level, by the level's key. Every level
   * has a state of its own, shared by the timeframes.
   */
  split?: (ctx: Ctx) => ReadonlyMap<string, Ctx>;
  scope: "client" | "server";
  /** Native timeframe of a server rule (PRD §11.2); without it the Hint takes the one of the evaluation, if any. */
  tf?: TF;
  /** The condition does not depend on the chart's timeframe: neither the Hint nor its cooldown has one, so switching repeats nothing. */
  anyTf?: boolean;
  /** Which of its cases a payload is about; a Hint ends when the rule goes over to another one. */
  variant?: (payload: HintPayload) => string;
  evaluate(ctx: Ctx & { active: boolean; held: HintPayload | null }): HintPayload | null;
}

/** What the settings and the API need to know about a rule of the catalogue (PRD §11.3). */
export interface HintSpec {
  severity: Severity;
  scope: "client" | "server";
  /** Name in the settings panel. */
  title: string;
  /** Default of the per-rule sound switch. */
  sound: boolean;
}

/** The rules that exist so far; later tickets add theirs. H01–H05, H23–H25 and H27 are derived from Market Events (`derived.ts`), H28 comes from `lib/screener/pump-levels.ts`, H33 from `lib/screener/hour-move.ts`, H34 from `lib/screener/btc-fall.ts`. */
export const HINT_CATALOG = {
  H01: { severity: "warning", scope: "server", title: "Возможен пробой вверх", sound: true },
  H02: { severity: "warning", scope: "server", title: "Возможен пробой вниз", sound: true },
  // H03 and H05 lose after costs on history, so they are not critical; back by hand once a backtest shows a profit (DECISIONS.md, 2026-12-25).
  // Silent by default: a confirmed Breakout and an Impulse already have the sound of their Signal (PRD §13.1)
  H03: { severity: "warning", scope: "server", title: "Пробой подтверждён", sound: false },
  H04: { severity: "warning", scope: "server", title: "Ложный пробой", sound: true },
  H05: { severity: "warning", scope: "server", title: "Импульс за 5 мин", sound: false },
  // info rules are silent by default: PRD §13.1 has sounds for warning and critical
  H06: { severity: "info", scope: "client", title: "Цена у плотности", sound: false },
  H07: { severity: "warning", scope: "client", title: "Плотность снята", sound: true },
  // with the grid on the last candle it can come every 6 candles: a card, no sound
  H08: { severity: "warning", scope: "client", title: "Цена в зоне Fib 1.414–1.618", sound: false },
  H09: { severity: "info", scope: "server", title: "OI растёт вместе с ценой", sound: false },
  H10: { severity: "warning", scope: "server", title: "Рост на закрытии шортов", sound: true },
  H11: { severity: "critical", scope: "server", title: "Каскад ликвидаций", sound: true },
  H12: { severity: "info", scope: "client", title: "Аномальный объём", sound: false },
  H13: { severity: "info", scope: "client", title: "Перевес в стакане", sound: false },
  H14: { severity: "info", scope: "server", title: "Толпа в одной стороне", sound: false },
  H15: { severity: "info", scope: "client", title: "Дивергенция цены и CVD", sound: false },
  H16: { severity: "critical", scope: "client", title: "Данные устарели", sound: true },
  H17: { severity: "info", scope: "client", title: "Боковик", sound: false },
  H18: { severity: "info", scope: "client", title: "Скоро расчёт funding", sound: false },
  H19: { severity: "warning", scope: "client", title: "Спред расширен", sound: true },
  H20: { severity: "warning", scope: "server", title: "BTC двигается", sound: true },
  H21: { severity: "info", scope: "client", title: "Цена у зоны старшего ТФ", sound: false },
  H22: { severity: "warning", scope: "client", title: "Снятие ликвидности", sound: true },
  H23: { severity: "warning", scope: "server", title: "Истощение движения", sound: true },
  // raised as info until the backtest has shown an expectation above 0 (PRD §11.3); it sounds all the same, H23 told to wait for it
  H24: { severity: "critical", scope: "server", title: "Триггер разворота (звук у окупаемых планов)", sound: true },
  H25: { severity: "warning", scope: "server", title: "План разворота отменён (звук у окупаемых планов)", sound: true },
  H26: { severity: "info", scope: "client", title: "Цена далеко от VWAP (при включённом VWAP)", sound: false },
  // the alert itself has a sound
  H27: { severity: "critical", scope: "server", title: "Ценовой алерт", sound: false },
  H28: { severity: "warning", scope: "server", title: "Памп дошёл до 4ч уровня (любая монета)", sound: true },
  H29: { severity: "warning", scope: "client", title: "Плотность уже снимали", sound: true },
  H30: { severity: "info", scope: "client", title: "Возврат к пробитой 4ч наклонной (при включённых наклонных)", sound: false },
  H31: { severity: "info", scope: "client", title: "Сняты равные минимумы / максимумы (при включённой структуре)", sound: false },
  H32: { severity: "info", scope: "client", title: "BOS 15m после снятия (при включённой структуре)", sound: false },
  // silent: as H05, it loses nothing by waiting for a look, and there are about 18 a day more than Impulses
  H33: { severity: "warning", scope: "server", title: "Ход от 10% за час (любая монета)", sound: false },
  // it sounds: the entry is worth something for a minute only
  H34: { severity: "warning", scope: "server", title: "Падение вместе с BTC (любая монета)", sound: true },
} as const satisfies Record<string, HintSpec>;

/** Hints about any coin of the market, not the chart's: a card on every chart that opens the coin, and a browser notification. */
export const isMarketWide = (ruleId: string): boolean => ruleId === "H28" || ruleId === "H33" || ruleId === "H34";

export type HintRuleId = keyof typeof HINT_CATALOG;
export const HINT_RULE_IDS = Object.keys(HINT_CATALOG) as HintRuleId[];

export const isHintRuleId = (id: string): id is HintRuleId => Object.hasOwn(HINT_CATALOG, id);

const SEVERITIES: readonly Severity[] = ["info", "warning", "critical"];
export const severityRank = (severity: Severity): number => SEVERITIES.indexOf(severity);

/** The trader's settings of a rule, or its defaults: on, every severity shown. */
export function hintRuleSettings(settings: Settings["hints"], id: string): Settings["hints"][string] {
  return settings[id] ?? { enabled: true, sound: isHintRuleId(id) && HINT_CATALOG[id].sound, minSeverity: "info" };
}

/** Whether a new Hint makes a sound: its rule's switch, and for a Trade Plan (H24, H25) that it pays its costs. */
export const hintSounds = (settings: Settings["hints"], hint: Pick<Hint, "ruleId" | "payload">): boolean =>
  hintRuleSettings(settings, hint.ruleId).sound && !isQuietPlan(hint);

/** A Trade Plan (H24, H25) that does not pay its costs: on the chart, but it calls nobody. */
export const isQuietPlan = ({ payload }: Pick<Hint, "payload">): boolean => payload.unpaid !== undefined && !CFG.soundUnpaidPlans;

/** `value > threshold`, let go only `hysteresisFrac` below it once the condition holds (PRD §11.2). */
export const above = (value: number, threshold: number, active: boolean): boolean =>
  value > (active ? threshold * (1 - CFG.hysteresisFrac) : threshold);

/** `value ≥ threshold`, with the same hysteresis as `above`. */
export const atLeast = (value: number, threshold: number, active: boolean): boolean =>
  value >= (active ? threshold * (1 - CFG.hysteresisFrac) : threshold);

/** `value ≤ threshold`, let go only `hysteresisFrac` above it. */
const atMost = (value: number, threshold: number, active: boolean): boolean =>
  value <= (active ? threshold * (1 + CFG.hysteresisFrac) : threshold);

/** `value < threshold`, let go only `hysteresisFrac` above it. */
const below = (value: number, threshold: number, active: boolean): boolean =>
  value < (active ? threshold * (1 + CFG.hysteresisFrac) : threshold);

/** The spread is past both thresholds of H19; without a tickSize it never is: a few ticks would pass for a wide spread. */
export const isWideSpread = ({ bps, medianBps, ticks }: Omit<SpreadReading, "wideSec">, active: boolean): boolean =>
  medianBps > 0 && ticks !== null && atLeast(ticks, CFG.spread.minTicks, active) && above(bps, CFG.spread.mult * medianBps, active);

const round = (value: number, digits: number) => Number(value.toFixed(digits));
/** Prices are bin middles, so float noise would show: 12 significant digits are more than any tick needs. */
const roundPrice = (value: number) => Number(value.toPrecision(12));

type CooldownRuleId = keyof typeof CFG.cooldownMin | keyof typeof CFG.cooldownBars;
type RuleId<S extends HintSpec["scope"]> = { [K in CooldownRuleId]: (typeof HINT_CATALOG)[K]["scope"] extends S ? K : never }[CooldownRuleId];

/** What the client rules read about the chart in front of the trader; later rules add their inputs. */
export interface ClientHintContext {
  /** Exchange time, ms. */
  nowMs: number;
  /** Candles and lines of the chart; null while they are loading, being repaired, or the data is stale. */
  chart: ChartReading | null;
  /** The symbol's next funding charge, exchange time; null while unknown. */
  nextFundingAt: number | null;
  /** Since the exchange last sent the page market data, ms. */
  dataAgeMs: number;
  /** Since the shown order book lost its sync, ms; null while it is in sync, still loading or hidden. */
  bookLostMs: number | null;
  /** Confirmed Walls of the shown book; none while it is not live or not shown. */
  walls: readonly Pick<Wall, "side" | "from" | "to" | "price" | "usdt" | "distPct">[];
  /** Walls of it, new or confirmed, near the price at a level where Walls were pulled `book.wall.repeat.minPulls` times and more. */
  repeatedWalls: readonly Pick<Wall, "side" | "from" | "to" | "price" | "usdt" | "pulls">[];
  /** Walls just gone from it that no trade hit. */
  pulledWalls: readonly Pick<VanishedWall, "side" | "price" | "usdt" | "leftUsdt">[];
  /** Imbalance (−1…+1) of the band of H13, and for how long it has been past the threshold on this side, ms. */
  imbalance: { value: number; heldMs: number } | null;
  /** Spread of the last second and its median over the hour. */
  spread: SpreadReading | null;
  /** The rating's CHOP threshold from the settings (`srThresholds`): H17 speaks of the same «пила» as its penalty. */
  chopThreshold: number;
}

/** A rule about the chart's candles, the lines drawn over them, or funding. */
const chartRule = (
  id: RuleId<"client">, evaluate: HintRule<ClientHintContext>["evaluate"],
  options: Pick<HintRule<ClientHintContext>, "oncePerRun" | "left" | "anyTf" | "variant" | "split"> = {},
): HintRule<ClientHintContext> => ({
  id, severity: HINT_CATALOG[id].severity, scope: "client", ...cooldownOf(id), ...options, evaluate,
});

function cooldownOf(id: CooldownRuleId): Pick<HintRule<never>, "cooldownSec" | "cooldownBars"> {
  const bars: Partial<Record<CooldownRuleId, number>> = CFG.cooldownBars;
  const min: Partial<Record<CooldownRuleId, number>> = CFG.cooldownMin;
  return { cooldownSec: (min[id] ?? 0) * 60, ...(bars[id] !== undefined && { cooldownBars: bars[id] }) };
}

/** A rule about the order book or the quotes of the chart's symbol. */
const bookRule = (
  id: RuleId<"client">, evaluate: HintRule<ClientHintContext>["evaluate"], variant?: (payload: HintPayload) => string,
): HintRule<ClientHintContext> => chartRule(id, evaluate, { anyTf: true, ...(variant && { variant }) });

const candleVariant = (p: HintPayload) => String(p.candle);
const priceOf = (chart: ChartReading): number => chart.candles.at(-1)!.c;

type Levels = NonNullable<ChartReading["levels"]>;

/** One context per level, holding that level alone. */
const withLevels = (ctx: ClientHintContext, levels: readonly (readonly [string, Levels])[]): Map<string, ClientHintContext> =>
  new Map(levels.map(([key, one]) => [key, { ...ctx, chart: ctx.chart && { ...ctx.chart, levels: one } }]));

/** Every HTF Zone of the chart on its own. */
function zoneLevels({ chart }: ClientHintContext): [string, Levels][] {
  const levels = chart?.levels;
  if (!levels) return [];
  return levels.zones.map((zone) => [`${levels.htf}:${zone.key}`, { ...levels, ph: null, pl: null, zones: [zone] }]);
}

/** The period levels of the chart, each on its own. */
function periodLevels({ chart }: ClientHintContext): [string, Levels][] {
  const levels = chart?.levels;
  if (!levels) return [];
  const { htf, ph, pl } = levels;
  return [
    ...(ph === null ? [] : [[`${htf}:PH:${ph}`, { htf, ph, pl: null, zones: [] }] as [string, Levels]]),
    ...(pl === null ? [] : [[`${htf}:PL:${pl}`, { htf, ph: null, pl, zones: [] }] as [string, Levels]]),
  ];
}

type WatchedLevel = SweepLevel & { level: string; s?: number };

/** What H22 watches of a context narrowed to one level: beyond a resistance the stops are above it, beyond a support below. */
function sweepLevel({ ph, pl, zones: [zone] }: Levels): WatchedLevel | null {
  if (ph !== null) return { edge: "high", price: ph, level: "PH" };
  if (pl !== null) return { edge: "low", price: pl, level: "PL" };
  if (!zone || zone.strength < CFG.zone.minStrength) return null;
  return zone.role === "R" ? { edge: "high", price: zone.hi, level: "zone", s: zone.strength }
    : { edge: "low", price: zone.lo, level: "zone", s: zone.strength };
}

/** The last `n` closed candles, only right after the newest of them closed: later its news is old. */
function justClosed(chart: ChartReading | null, n: number, nowMs: number): Candle[] | null {
  const candles = chart && closedTail(chart, n);
  return candles && nowMs - candles.at(-1)!.t - tfMs(chart.tf) <= CFG.closeFreshSec * 1000 ? candles : null;
}

/** The levels the newest closed candle swept, one a side: PH / PL before the zones around them, the strongest zone first. */
function sweptLevels(ctx: ClientHintContext): Map<string, ClientHintContext> {
  const candles = justClosed(ctx.chart, CFG.sweep.insideBars + 2, ctx.nowMs);
  if (!candles) return new Map();
  const sides = new Set<string>();
  return withLevels(ctx, [...periodLevels(ctx), ...zoneLevels(ctx)].filter(([, one]) => {
    const level = sweepLevel(one);
    if (!level || sides.has(level.edge) || !isSwept(candles, level)) return false;
    sides.add(level.edge);
    return true;
  }));
}

/** The candle closed not long ago: later its news is old. */
const isNews = (closedAt: number, nowMs: number) => nowMs - closedAt <= CFG.closeFreshSec * 1000;

/** Every sweep of equal highs or lows on its own: a sweep is told of once, on every timeframe. */
const sweptEquals = (ctx: ClientHintContext): Map<string, ClientHintContext> =>
  new Map((ctx.chart?.structure?.equals ?? []).filter((l) => l.swept).map((level) => [level.key, { ...ctx, chart: { ...ctx.chart!, structure: { equals: [level] } } }]));

/** Client rules (PRD §11.2): evaluated in the browser for the chart's symbol and timeframe. */
export const CLIENT_RULES: readonly HintRule<ClientHintContext>[] = [
  {
    id: "H16",
    severity: HINT_CATALOG.H16.severity,
    cooldownSec: 0,
    scope: "client",
    evaluate: ({ dataAgeMs, bookLostMs, active }) => {
      if (above(dataAgeMs, DEFAULTS.ws.staleSec * 1000, active)) return { reason: "ws", ageSec: Math.floor(dataAgeMs / 1000) };
      if (bookLostMs !== null && above(bookLostMs, CFG.bookDesyncSec * 1000, active)) {
        return { reason: "book", ageSec: Math.floor(bookLostMs / 1000) };
      }
      return null;
    },
  },
  bookRule("H06", ({ walls, held }) => {
    // the Wall already spoken of has the wider way out; any other has to come within the threshold itself
    const spokenOf = (w: (typeof walls)[number]) => held !== null && held.wall === w.side && Number(held.price) >= w.from && Number(held.price) < w.to;
    const near = walls.filter((w) => atMost(w.distPct, CFG.wall.nearPct, spokenOf(w)));
    const wall = near.find(spokenOf) ?? near.reduce<(typeof walls)[number] | null>((a, b) => (a && a.distPct <= b.distPct ? a : b), null);
    // `wall`, not `side`: a Wall can stop the price or be eaten, so the marker is no arrow
    return wall && { wall: wall.side, price: roundPrice(wall.price), usdt: Math.round(wall.usdt), dist: round(wall.distPct, 3) };
  }, (p) => String(p.wall)),
  bookRule("H07", ({ pulledWalls }) => {
    const wall = pulledWalls.reduce<(typeof pulledWalls)[number] | null>((a, b) => (a && a.usdt >= b.usdt ? a : b), null);
    return wall && { wall: wall.side, price: roundPrice(wall.price), usdt: Math.round(wall.usdt), left: Math.round(wall.leftUsdt) };
  }),
  bookRule("H29", ({ repeatedWalls, held }) => {
    // the Wall already spoken of keeps its card while it stands; else the one pulled most often, then the largest
    const spokenOf = held && repeatedWalls.find((w) => held.wall === w.side && Number(held.price) >= w.from && Number(held.price) < w.to);
    const wall = spokenOf ?? repeatedWalls.reduce<(typeof repeatedWalls)[number] | null>(
      (a, b) => (a && (a.pulls > b.pulls || (a.pulls === b.pulls && a.usdt >= b.usdt)) ? a : b), null);
    return wall && { wall: wall.side, price: spokenOf ? held!.price : roundPrice(wall.price), usdt: Math.round(wall.usdt), pulls: wall.pulls };
  }, (p) => `${p.wall}:${p.price}`),
  chartRule("H08", ({ chart, held }) => {
    if (!chart?.fibZone) return null;
    const from = Math.min(...chart.fibZone);
    const to = Math.max(...chart.fibZone);
    if (from === to) return null; // a candle of a few ticks: rounded to the tick, the zone is one price
    const pad = held?.from === from && held.to === to ? (to - from) * CFG.hysteresisFrac : 0;
    const price = priceOf(chart);
    return inZone(price, from - pad, to + pad) ? { from, to, price } : null;
  }, { oncePerRun: true, variant: (p) => `${p.from}-${p.to}` }),
  chartRule("H12", ({ chart, nowMs, active }) => {
    const before = chart && closedTail(chart, CFG.volume.smaPeriod, true);
    if (!before) return null;
    const candle = chart.candles.at(-1)!;
    const ms = tfMs(chart.tf);
    const elapsed = candle.closed ? ms : nowMs - candle.t;
    if (elapsed < CFG.volume.fromFrac * ms) return null;
    const x = rvol(candle.qv, elapsed, ms, before.map((c) => c.qv), CFG.volume.smaPeriod);
    return x !== null && atLeast(x, CFG.volume.mult, active) ? { x: round(x, 2), candle: candle.t } : null;
  }, { oncePerRun: true, variant: candleVariant }),
  bookRule("H13", ({ imbalance, held }) => {
    if (imbalance === null) return null;
    const { value, heldMs } = imbalance;
    const side: Side = value > 0 ? "long" : "short";
    const active = held?.side === side;
    if (!atLeast(Math.abs(value), CFG.imbalance.min, active) || (!active && heldMs <= CFG.imbalance.holdSec * 1000)) return null;
    return { side, pct: Math.round(Math.abs(value) * 100) };
  }, (p) => String(p.side)),
  bookRule("H19", ({ spread, active }) =>
    spread !== null && isWideSpread(spread, active) && (active || spread.wideSec >= CFG.spread.holdSec)
      ? { bps: round(spread.bps, 3), median: round(spread.medianBps, 3) } : null),
  chartRule("H15", ({ chart, nowMs }) => {
    const candles = justClosed(chart, CFG.divergence.bars, nowMs);
    const kind = candles && cvdDivergence(candles);
    // `side`: where the divergence points, against the new extreme
    return kind ? { side: kind === "high" ? "short" : "long", candle: candles.at(-1)!.t } : null;
  }),
  chartRule("H17", ({ chart, active, chopThreshold }) => {
    const { erBars, chopPeriod } = DEFAULTS.rating;
    const candles = chart && closedTail(chart, Math.max(erBars, chopPeriod) + 1);
    if (!candles) return null;
    const er = efficiencyRatio(candles.map((c) => c.c), erBars);
    const chop = choppiness(candles, chopPeriod);
    return er !== null && chop !== null && below(er, CFG.chop.maxEr, active) && above(chop, chopThreshold, active)
      ? { er: round(er, 3), chop: round(chop, 1) } : null;
  }),
  chartRule("H18", ({ nowMs, nextFundingAt }) => {
    const left = nextFundingAt === null ? 0 : nextFundingAt - nowMs;
    return left > 0 && left < CFG.funding.soonMin * 60_000 ? { min: Math.ceil(left / 60_000) } : null;
  }, {
    anyTf: true,
    // once per charge, whenever the page was opened: with the interval as a cooldown a late first Hint would silence the next
    split: (ctx) => new Map(ctx.nextFundingAt === null ? [] : [[String(ctx.nextFundingAt), ctx]]),
  }),
  chartRule("H21", ({ chart, active }) => {
    const levels = chart?.levels;
    const zone = levels?.zones[0];
    if (!chart || !zone || zone.strength < (active ? CFG.zone.keepStrength : CFG.zone.minStrength)) return null;
    const price = priceOf(chart);
    const distPct = (Math.max(0, zone.lo - price, price - zone.hi) / price) * 100;
    return atMost(distPct, CFG.zone.nearPct, active)
      ? { zone: zone.role, tf: levels.htf, from: zone.lo, to: zone.hi, s: zone.strength, dist: round(distPct, 3) } : null;
  }, {
    anyTf: true, split: (ctx) => withLevels(ctx, zoneLevels(ctx)),
    // one Hint a stay. The candles tell of a stay's end also when the page watched another chart or was reloaded meanwhile;
    // in the candle of the Hint itself only the price now does, because the price came to the zone in it
    left: ({ chart }, raisedAt) => {
      const zone = chart?.levels?.zones[0];
      if (!chart || !zone) return false;
      const price = priceOf(chart);
      const far = Math.max((price * CFG.zone.leftPct) / 100, (zone.hi - zone.lo) * CFG.zone.leftWidthFrac);
      const away = (low: number, high: number) => high > zone.hi + far || low < zone.lo - far;
      return chart.candles[0].t > raisedAt || away(price, price) || chart.candles.some(({ t, h, l }) => t >= raisedAt && away(l, h));
    },
  }),
  chartRule("H22", ({ chart }) => {
    const level = chart?.levels && sweepLevel(chart.levels);
    if (!level || !isInside(priceOf(chart), level)) return null;
    return {
      side: level.edge === "high" ? "short" : "long", level: level.level, tf: chart.levels!.htf, price: level.price,
      ...(level.s !== undefined && { s: level.s }), candle: closedTail(chart, 1)!.at(-1)!.t,
    };
  }, { split: sweptLevels }),
  chartRule("H26", ({ chart, active, held }) => {
    const vwap = chart?.vwap;
    if (!vwap || vwap.sigma <= 0 || vwap.minutes < CFG.vwap.minSessionMin) return null;
    const off = priceOf(chart) - vwap.vwap;
    const band = off > 0 ? "upper" : "lower";
    const sigmas = Math.abs(off) / vwap.sigma;
    return above(sigmas, CFG.vwap.sigmas, active && held?.band === band)
      ? { band, sigmas: round(sigmas, 2), pct: round((off / vwap.vwap) * 100, 2) } : null;
  }, { anyTf: true, variant: (p) => String(p.band) }),
  // it says where the price is and nothing of a side: such returns gave no more than a random entry
  chartRule("H30", ({ chart, nowMs, active }) => {
    const line = chart?.sloping[0];
    if (!chart || !line?.left) return null;
    const at = linePrice(line, nowMs);
    return atMost(Math.abs(priceOf(chart) - at), DEFAULTS.levels.sloping.nearAtr * line.atr, active)
      ? { edge: line.edge, price: Number(at.toPrecision(6)), touches: line.touches } : null;
  }, {
    anyTf: true,
    split: (ctx) => new Map((ctx.chart?.sloping ?? []).filter((l) => l.brokenAt !== null).map((line) => [line.key, { ...ctx, chart: { ...ctx.chart!, sloping: [line] } }])),
  }),
  // H31, H32: what has just happened and nothing of a side, as with H30
  chartRule("H31", ({ chart, nowMs }) => {
    const level = chart?.structure?.equals[0];
    return level?.swept && isNews(level.swept.at, nowMs) ? { edge: level.edge, price: level.price } : null;
  }, { anyTf: true, split: sweptEquals }),
  chartRule("H32", ({ chart, nowMs }) => {
    const level = chart?.structure?.equals[0];
    const bos = level?.swept?.bos;
    return bos && isNews(bos.at, nowMs) ? { edge: level.edge, price: bos.price } : null;
  }, { anyTf: true, split: sweptEquals }),
];

/** What the server rules read about one symbol; null = unknown, and a rule without its input stays silent. */
export interface ServerHintContext {
  /** OI and price change over the same 15 minutes, %. */
  oiChg15mPct: number | null;
  priceChg15mPct: number | null;
  /** Positions liquidated in the last minute by side, USDT. */
  liquidations: Readonly<Record<Side, number>>;
  /** `liq.cascade` of the symbol now, USDT. */
  cascadeUsdt: number | null;
  funding8hPct: number | null;
  /** Accounts long / accounts short; known for Focus and Candidates only. */
  longShortRatio: number | null;
  btcChg5mPct: number | null;
  beta: number | null;
}

const serverRule = (
  id: RuleId<"server">, tf: TF | undefined, evaluate: HintRule<ServerHintContext>["evaluate"], variant?: (payload: HintPayload) => string,
): HintRule<ServerHintContext> => ({
  id, severity: HINT_CATALOG[id].severity, cooldownSec: CFG.cooldownMin[id] * 60, scope: "server", ...(tf && { tf }), ...(variant && { variant }), evaluate,
});

/**
 * Market-wide rules (PRD §11.3), evaluated by the screener once a second for every listed symbol. `payload.side` is
 * where the price goes (the marker's arrow), so whose positions are liquidated or crowded has a key of its own.
 */
export const SERVER_RULES: readonly HintRule<ServerHintContext>[] = [
  serverRule("H09", "15m", ({ oiChg15mPct: oi, priceChg15mPct: price, active }) =>
    oi !== null && price !== null && atLeast(oi, CFG.oiMove.oiRisePct, active) && atLeast(price, CFG.oiMove.pricePct, active)
      ? { side: "long", oi: round(oi, 2), price: round(price, 2) } : null),
  serverRule("H10", "15m", ({ oiChg15mPct: oi, priceChg15mPct: price, active }) =>
    oi !== null && price !== null && atLeast(-oi, CFG.oiMove.oiFallPct, active) && atLeast(price, CFG.oiMove.pricePct, active)
      ? { oi: round(oi, 2), price: round(price, 2) } : null),
  serverRule("H11", "1m", ({ liquidations, cascadeUsdt, held }) => {
    if (cascadeUsdt === null) return null;
    const cascades = (side: Side) => atLeast(liquidations[side], cascadeUsdt, held?.liquidated === side);
    const larger: Side = liquidations.long >= liquidations.short ? "long" : "short";
    const smaller: Side = larger === "long" ? "short" : "long";
    // the side already spoken of stays while it still cascades
    const liquidated = held?.liquidated === smaller && cascades(smaller) ? smaller : cascades(larger) ? larger : null;
    return liquidated && { liquidated, usdt: Math.round(liquidations[liquidated]), threshold: Math.round(cascadeUsdt) };
  }, (p) => String(p.liquidated)),
  serverRule("H14", undefined, ({ funding8hPct: funding, longShortRatio: ratio, held }) => {
    const numbers = { ...(funding !== null && { funding8h: round(funding, 4) }), ...(ratio !== null && { ratio: round(ratio, 2) }) };
    // funding first: when the two disagree, it is what the crowd pays for
    const cases = [
      { crowd: "long", reason: "funding", value: funding, threshold: CFG.crowd.fundingLongPct },
      { crowd: "short", reason: "funding", value: funding === null ? null : -funding, threshold: CFG.crowd.fundingShortPct },
      { crowd: "long", reason: "ratio", value: ratio, threshold: CFG.crowd.longShortRatio },
    ];
    for (const { crowd, reason, value, threshold } of cases) {
      if (value !== null && atLeast(value, threshold, held?.crowd === crowd && held.reason === reason)) return { crowd, reason, ...numbers };
    }
    return null;
  }, (p) => `${p.reason}:${p.crowd}`),
  serverRule("H20", "5m", ({ btcChg5mPct: pct, beta, held }) => {
    if (pct === null || beta === null) return null;
    const side: Side = pct > 0 ? "long" : "short";
    const active = held?.side === side;
    return atLeast(Math.abs(pct), CFG.btcMove.pct, active) && above(beta, CFG.btcMove.minBeta, active)
      ? { side, pct: round(pct, 2), beta: round(beta, 2) } : null;
  }, (p) => String(p.side)),
];

export interface HintInput {
  ruleId: HintRuleId;
  severity?: Severity;
  ts: number;
  symbol: string;
  tf?: TF;
  /** Open time of the rule's own candle; its end caps where the marker goes. */
  candleTime?: number;
  /** The Market Event a derived Hint comes from. */
  eventId?: string;
  /** The level of a rule that has several (`HintRule.split`): two of them can raise in the same moment. */
  level?: string;
  payload: HintPayload;
}

/** A Hint with its id and text. A derived Hint's id is made of its event, so one event can never give two. */
export function makeHint({ ruleId, severity, ts: at, symbol, tf, candleTime, eventId, level, payload }: HintInput): Hint {
  const ts = Math.round(at); // the measured clock offset can end in half a millisecond
  return {
    id: eventId === undefined ? `${ruleId}:${symbol}:${tf ?? ""}:${ts}${level === undefined ? "" : `:${level}`}` : `${ruleId}:${eventId}`,
    ts, symbol, ruleId, severity: severity ?? HINT_CATALOG[ruleId].severity, text: hintText(ruleId, payload), payload,
    ...(tf !== undefined && { tf }), ...(candleTime !== undefined && { candleTime }), ...(eventId !== undefined && { eventId }),
  };
}
