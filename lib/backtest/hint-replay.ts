import { DEFAULTS } from "@/config/defaults";
import { buildFibGrid, roundToTick } from "@/lib/fib/levels";
import type { ChartReading } from "@/lib/hints/chart-reading";
import { HintEngine } from "@/lib/hints/engine";
import { CLIENT_RULES, SERVER_RULES, type ClientHintContext, type ServerHintContext } from "@/lib/hints/rules";
import { VwapSums } from "@/lib/indicators/vwap";
import { approximatePoc, HTF_MS, levelLines, periodLevels, pocTouched, type PeriodLevels } from "@/lib/levels/period";
import { buildZones, chartConfluences, pickZones, scoreZones, type ScoredShownZone, type ZonesModel } from "@/lib/levels/zones";
import { relativeToBenchmark } from "@/lib/rating/rating-engine";
import type { Candle, Hint, Side } from "@/lib/types";
import type { Benchmark } from "./benchmark";
import type { Minutes, SymbolHistory } from "./history";
import { HINT_SIDES, isHistoryHint } from "./hint-sides";
import type { OiHistory } from "./oi-history";
import { BAR_MS } from "./params";

const MIN_MS = 60_000;
const DAY_MS = HTF_MS["1d"];
const TF = "5m";
const HTF = "1d";
const OI_MIN = DEFAULTS.bybit.oiChangeMin;
const LEVELS = DEFAULTS.levels;
const [ZONE_FROM, ZONE_TO] = DEFAULTS.fib.zones.highlight;
const { staleMin: RATIO_AGE_MIN, publishDelaySec: RATIO_DELAY_SEC } = DEFAULTS.candidates.longShort;
const NO_LIQUIDATIONS = { long: 0, short: 0 };

export interface RaisedHint {
  hint: Hint;
  /** The trade it speaks for. */
  side: Side;
  inUniverse: boolean;
}

/** The moment the Hints are looked at. */
export interface HintStepInput {
  /** Exchange time, ms. */
  ts: number;
  /** Index of the minute and of the point of its path. */
  minute: number;
  point: number;
  /** The part of the minute that has passed, and the forming 5m candle with it. */
  part: Candle;
  forming: Candle;
  inUniverse: boolean;
}

/**
 * The rule Hints of one symbol over its history (PRD §12.2): the live rules and engine, on what the chart and the server
 * would have read. The chart is as it is by default: 5m, the Fib grid on the last closed candle, levels of the day; the
 * VWAP is taken as shown, or H26 would not exist.
 */
export class HintReplay {
  private readonly chart = new HintEngine(CLIENT_RULES.filter((rule) => isHistoryHint(rule.id)));
  private readonly server = new HintEngine(SERVER_RULES.filter((rule) => isHistoryHint(rule.id)));
  private readonly minutes: Minutes;
  private readonly tick: number;
  private closed: readonly Candle[] = [];
  /** The closed candles and the forming one, which every step replaces. */
  private candles: Candle[] = [];
  private fibZone: readonly [number, number] | null = null;
  private beta: number | null = null;
  private day: { t: number; levels: PeriodLevels | null; zones: ZonesModel | null; poc: number | null; h: number; l: number } | null = null;
  private scored: { model: ZonesModel; fibZone: HintReplay["fibZone"]; touched: boolean; zones: ScoredShownZone[] } | null = null;
  /** Null after missing minutes, until the next day. */
  private vwap: VwapSums | null = null;
  private ratioAt = 0;

  constructor(
    private readonly history: SymbolHistory, private readonly oi: OiHistory, private readonly bench: Benchmark | null,
    private readonly chopThreshold: number,
    /** The Hints are looked at from here on. */
    private readonly from: number,
  ) {
    this.minutes = history.minutes;
    this.tick = tickOf(history.minutes);
  }

  /** The minute `i` opens; `closed` are the 5m candles before it. */
  open(i: number, closed: readonly Candle[]): void {
    const { t, o } = this.minutes;
    const hole = i > 0 && t[i] !== t[i - 1] + MIN_MS;
    if (closed !== this.closed) {
      this.closed = closed;
      this.candles = [...closed, closed[closed.length - 1]];
      this.fibZone = this.gridZone(t[i]);
      this.beta = null;
    }
    const day = Math.floor(t[i] / DAY_MS) * DAY_MS;
    if (this.day?.t !== day) {
      this.openDay(day, o[i]);
      this.vwap = t[i] === day ? new VwapSums() : null;
    } else if (hole) this.vwap = null;
  }

  /** The minute is over. */
  close(minute: Candle): void {
    this.vwap?.add(minute);
  }

  step({ ts, minute, point, part, forming, inUniverse }: HintStepInput): RaisedHint[] {
    if (this.closed.length === 0 || ts < this.from) return [];
    this.candles[this.candles.length - 1] = forming;
    const chart = this.reading(part);
    const { symbol } = this.history;
    const client: ClientHintContext = {
      nowMs: ts, chart, nextFundingAt: null, dataAgeMs: 0, bookLostMs: null, walls: [], pulledWalls: [], repeatedWalls: [], imbalance: null, spread: null,
      chopThreshold: this.chopThreshold,
    };
    const raised = [
      ...this.chart.step({ symbol, tf: TF }, client, ts).raised,
      ...this.server.step({ symbol }, this.serverContext(minute, point, ts, part.c, inUniverse), ts).raised,
    ];
    return raised.flatMap((hint) => (isHistoryHint(hint.ruleId) ? [{ hint, side: HINT_SIDES[hint.ruleId].side(hint.payload, { candles: this.candles }), inUniverse }] : []));
  }

  private reading(part: Candle): ChartReading {
    const { day, vwap, fibZone } = this;
    let levels: ChartReading["levels"] = null;
    if (day) {
      day.h = Math.max(day.h, part.h);
      day.l = Math.min(day.l, part.l);
      if (day.levels) {
        levels = { htf: HTF, ph: day.levels.ph, pl: day.levels.pl, zones: day.zones ? pickZones(this.scoredZones(day.zones, day.levels), day.zones.atr, part.c) : [] };
      }
    }
    const session = vwap?.with(part);
    return {
      symbol: this.history.symbol, tf: TF, candles: this.candles, fibZone, levels,
      vwap: session && day ? { ...session, minutes: (part.t - day.t) / MIN_MS + 1 } : null,
      sloping: [], // H30 has no side to trade
      structure: null, // nor have H31 and H32
    };
  }

  /** The zones with their strength: the same until the Fib grid moves or the price touches the POC. */
  private scoredZones(model: ZonesModel, levels: PeriodLevels): readonly ScoredShownZone[] {
    const { h, l, poc } = this.day!;
    const cur = { h, l };
    const touched = poc !== null && pocTouched(poc, cur);
    if (this.scored?.model !== model || this.scored.fibZone !== this.fibZone || this.scored.touched !== touched) {
      const lines = levelLines({ ...levels, cur }, poc, LEVELS.showPc);
      this.scored = { model, fibZone: this.fibZone, touched, zones: scoreZones(model, chartConfluences(lines, this.fibZone), this.tick) };
    }
    return this.scored.zones;
  }

  private gridZone(nowMs: number): readonly [number, number] | null {
    const grid = buildFibGrid(this.closed, {
      orientation: "extension", anchorMode: "candle", forming: false, manualT: null, tickSize: this.tick, tfMs: BAR_MS, nowMs,
      ks: DEFAULTS.fib.levels, doji: DEFAULTS.fib.doji, zigzag: DEFAULTS.fib.zigzag,
    });
    const at = (k: number) => grid?.levels.find((l) => l.k === k)?.price;
    const [from, to] = [at(ZONE_FROM), at(ZONE_TO)];
    return from === undefined || to === undefined ? null : [from, to];
  }

  /** The levels of the day that begins at `t` (PRD §5): High, Low and POC of the day before, the zones of the closed days. */
  private openDay(t: number, open: number): void {
    const closed = this.history.daily.filter((c) => c.t < t).slice(1 - LEVELS.historyBars[HTF]);
    const forming: Candle = { t, o: open, h: open, l: open, c: open, v: 0, qv: 0, takerBuyQv: 0, trades: 0, closed: false };
    const levels = periodLevels([...closed, forming], HTF, t, LEVELS.atrPeriod);
    const poc = levels && approximatePoc(this.closed, levels.prevT, levels.curT, levels.atr === null ? 0 : levels.atr * LEVELS.pocBinAtr);
    this.day = { t, levels, zones: buildZones(closed, HTF, LEVELS.atrPeriod), poc: poc === null ? null : roundToTick(poc, this.tick), h: open, l: open };
  }

  private serverContext(i: number, point: number, ts: number, price: number, inUniverse: boolean): ServerHintContext {
    const { t, o } = this.minutes;
    const live = i >= OI_MIN && t[i - OI_MIN] === t[i] - OI_MIN * MIN_MS;
    const btcChg5mPct = this.bench?.change5mPct(t[i], point) ?? null;
    return {
      oiChg15mPct: this.oi.changePct(t[i], OI_MIN, DEFAULTS.candidates.oiFallback.hintMaxAgeMin),
      priceChg15mPct: live ? (price / o[i - OI_MIN] - 1) * 100 : null,
      liquidations: NO_LIQUIDATIONS, cascadeUsdt: null, funding8hPct: null,
      longShortRatio: this.ratio(ts),
      btcChg5mPct,
      beta: inUniverse && btcChg5mPct !== null ? this.betaNow() : null,
    };
  }

  /** Accounts long / short, as of the last point that was out by `ts`: live a point comes some seconds after its time. */
  private ratio(ts: number): number | null {
    const { ratios } = this.history;
    while (this.ratioAt < ratios.length && ratios[this.ratioAt].t + RATIO_DELAY_SEC * 1000 <= ts) this.ratioAt++;
    const last = ratios[this.ratioAt - 1];
    return last && ts - last.t <= RATIO_AGE_MIN * MIN_MS ? last.ratio : null;
  }

  /** β as the rating has it; the same for the whole 5m candle. */
  private betaNow(): number | null {
    if (this.beta === null) {
      const { betaValue } = relativeToBenchmark(this.history.symbol, this.closed, this.bench?.closes5m ?? null, null);
      this.beta = betaValue === null ? NaN : Math.round(betaValue * 100) / 100;
    }
    return Number.isNaN(this.beta) ? null : this.beta;
  }
}

/** The tickSize the prices of the history are multiples of: the archive does not tell it. */
export function tickOf({ o, h, l, c }: Pick<Minutes, "o" | "h" | "l" | "c">): number {
  let digits = 0;
  const columns = [o, h, l, c];
  for (const column of columns) for (const price of column) {
    for (; digits < 12; digits++) {
      const scaled = price * 10 ** digits;
      if (Math.abs(scaled - Math.round(scaled)) <= Math.max(1e-6, scaled * 1e-9)) break;
    }
  }
  let tick = 0;
  for (const column of columns) for (const price of column) {
    let a = Math.round(price * 10 ** digits);
    while (a > 0) [tick, a] = [a, tick % a];
    if (tick === 1) return Number((1 / 10 ** digits).toFixed(digits));
  }
  return Number((tick / 10 ** digits).toFixed(digits)) || 1;
}
