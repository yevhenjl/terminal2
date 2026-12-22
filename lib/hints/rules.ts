import { DEFAULTS } from "@/config/defaults";
import type { Hint, Settings, Severity, Side, TF } from "@/lib/types";
import { hintText } from "./texts";

const CFG = DEFAULTS.hints;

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
  scope: "client" | "server";
  /** Native timeframe of a server rule (PRD §11.2); without it the Hint takes the one of the evaluation, if any. */
  tf?: TF;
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

/** The rules that exist so far; later tickets add theirs. H01–H05 are derived from Market Events (`derived.ts`). */
export const HINT_CATALOG = {
  H01: { severity: "warning", scope: "server", title: "Возможен пробой вверх", sound: true },
  H02: { severity: "warning", scope: "server", title: "Возможен пробой вниз", sound: true },
  // silent by default: a confirmed Breakout and an Impulse already have the sound of their Signal (PRD §13.1)
  H03: { severity: "critical", scope: "server", title: "Пробой подтверждён", sound: false },
  H04: { severity: "warning", scope: "server", title: "Ложный пробой", sound: true },
  H05: { severity: "critical", scope: "server", title: "Импульс за 5 мин", sound: false },
  // info rules are silent by default: PRD §13.1 has sounds for warning and critical
  H09: { severity: "info", scope: "server", title: "OI растёт вместе с ценой", sound: false },
  H10: { severity: "warning", scope: "server", title: "Рост на закрытии шортов", sound: true },
  H11: { severity: "critical", scope: "server", title: "Каскад ликвидаций", sound: true },
  H14: { severity: "info", scope: "server", title: "Толпа в одной стороне", sound: false },
  H16: { severity: "critical", scope: "client", title: "Данные устарели", sound: true },
  H20: { severity: "warning", scope: "server", title: "BTC двигается", sound: true },
} as const satisfies Record<string, HintSpec>;

export type HintRuleId = keyof typeof HINT_CATALOG;
export const HINT_RULE_IDS = Object.keys(HINT_CATALOG) as HintRuleId[];

export const isHintRuleId = (id: string): id is HintRuleId => Object.hasOwn(HINT_CATALOG, id);

const SEVERITIES: readonly Severity[] = ["info", "warning", "critical"];
export const severityRank = (severity: Severity): number => SEVERITIES.indexOf(severity);

/** The trader's settings of a rule, or its defaults: on, every severity shown. */
export function hintRuleSettings(settings: Settings["hints"], id: string): Settings["hints"][string] {
  return settings[id] ?? { enabled: true, sound: isHintRuleId(id) && HINT_CATALOG[id].sound, minSeverity: "info" };
}

/** `value > threshold`, let go only `hysteresisFrac` below it once the condition holds (PRD §11.2). */
export const above = (value: number, threshold: number, active: boolean): boolean =>
  value > (active ? threshold * (1 - CFG.hysteresisFrac) : threshold);

/** `value ≥ threshold`, with the same hysteresis as `above`. */
export const atLeast = (value: number, threshold: number, active: boolean): boolean =>
  value >= (active ? threshold * (1 - CFG.hysteresisFrac) : threshold);

/** What the client rules read about the chart in front of the trader; later rules add their inputs. */
export interface ClientHintContext {
  /** Since the exchange last sent the page market data, ms. */
  dataAgeMs: number;
  /** Since the shown order book lost its sync, ms; null while it is in sync, still loading or hidden. */
  bookLostMs: number | null;
}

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

const round = (value: number, digits: number) => Number(value.toFixed(digits));

type ServerRuleId = keyof typeof CFG.cooldownMin;
const serverRule = (
  id: ServerRuleId, tf: TF | undefined, evaluate: HintRule<ServerHintContext>["evaluate"], variant?: (payload: HintPayload) => string,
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
  payload: HintPayload;
}

/** A Hint with its id and text. A derived Hint's id is made of its event, so one event can never give two. */
export function makeHint({ ruleId, severity, ts: at, symbol, tf, candleTime, eventId, payload }: HintInput): Hint {
  const ts = Math.round(at); // the measured clock offset can end in half a millisecond
  return {
    id: eventId === undefined ? `${ruleId}:${symbol}:${tf ?? ""}:${ts}` : `${ruleId}:${eventId}`,
    ts, symbol, ruleId, severity: severity ?? HINT_CATALOG[ruleId].severity, text: hintText(ruleId, payload), payload,
    ...(tf !== undefined && { tf }), ...(candleTime !== undefined && { candleTime }), ...(eventId !== undefined && { eventId }),
  };
}
