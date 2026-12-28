import { DEFAULTS } from "@/config/defaults";
import type { AlertFiring } from "@/lib/alerts/events";
import { chartHref } from "@/lib/chart/chart-link";
import { alertHint } from "@/lib/hints/derived";
import { btcFallHistory, num } from "@/lib/hints/texts";
import { touchesText } from "@/lib/levels/sloping";
import { formatPct, formatTurnover } from "@/lib/assets/view";
import { pumpsText } from "@/lib/waking/texts";
import type { ReversalRow } from "@/lib/reversal/events";
import { signedR, tradeWord } from "@/lib/reversal/labels";
import type { Retest } from "@/lib/screener/retest";
import type { WakingRow } from "@/lib/waking/events";
import type { Hint, Severity, TF } from "@/lib/types";

const ICON: Record<Severity, string> = { info: "ℹ️", warning: "⚠️", critical: "⚡" };

const ESCAPED: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
/** Text for Telegram's HTML parse mode. */
export const escapeHtml = (text: string): string => text.replace(/[&<>"]/g, (c) => ESCAPED[c]);

const chartLink = (symbol: string, tf: TF | undefined, baseUrl: string): string =>
  `<a href="${escapeHtml(baseUrl + chartHref({ symbol, tf }))}">Открыть график</a>`;

const late = (lateMin: number): string[] => (lateMin > 0 ? [`${lateMin} мин назад`] : []);

/** One line and, under it, the link to the chart (PRD §13.2). `parts` is plain text. */
function compose(icon: string, parts: readonly string[], symbol: string, tf: TF | undefined, baseUrl: string, lateMin: number): string {
  const line = [...parts, ...late(lateMin)].map(escapeHtml).join(" · ").replace(symbol, `<b>${symbol}</b>`);
  return `${icon} ${line}\n${chartLink(symbol, tf, baseUrl)}`;
}

/** `sr`: the coin's Scalp Rating, or undefined when it has none. */
export function hintMessage(hint: Hint, sr: number | undefined, baseUrl: string): (lateMin: number) => string {
  const { ruleId, symbol, tf, severity, payload } = hint;
  const parts: string[] = [];
  // the text of a market-wide Hint (H28, H33) names the coin itself
  if (!hint.text.includes(symbol)) parts.push(tf ? `${symbol} ${tf}` : symbol);
  // H03's own text gives no side: on the chart its marker shows it
  const confirmed = ruleId === "H03";
  parts.push(confirmed ? `Пробой ${payload.side === "long" ? "вверх" : "вниз"} подтверждён` : hint.text);
  // «Возможен пробой» is chosen by its Breakout Strength, so it says it next to the SR
  const likely = ruleId === "H01" || ruleId === "H02";
  if (sr !== undefined) parts.push(`SR ${Math.round(sr)}`);
  if ((sr === undefined || likely) && typeof payload.strength === "number") parts.push(`сила ${Math.round(payload.strength)}`);
  if (confirmed && typeof payload.rvol === "number") parts.push(`объём ×${payload.rvol.toFixed(1)}`);
  return (lateMin) => compose(ICON[severity], parts, symbol, tf, baseUrl, lateMin);
}

/**
 * The history of a row counts every Trigger of its side, while an advice is only a plan that pays its costs: the line
 * names the set it counted, gives no verdict on this plan and never says that a profit is confirmed.
 */
function adviceHistory(side: "long" | "short", history: ReversalRow["history"] | undefined): string {
  if (!history) return "По окупаемым планам прибыль на истории не подтверждена";
  const { n, expectancyR } = history;
  return `На истории все триггеры ${tradeWord(side)}а: ${signedR(expectancyR)} R после издержек, сделок ${n.toLocaleString("ru-RU")}; по окупаемым планам отдельно прибыль не подтверждена`;
}

/** What set the Trigger off. Without the row it is not known which of the two it was. */
function triggerText(row: ReversalRow | undefined): string {
  if (row?.trigger === "sweep") return "5m сняла ликвидность и вернулась за уровень";
  if (row?.trigger !== "break" || row.level === null) return "триггер разворота";
  return `1m закрылась ${row.side === "short" ? "ниже" : "выше"} ${num(row.level)}`;
}

/** «Рекомендую войти»: a Trigger (H24) as a plan to act on. `row`: its Setup; without it only what the Hint holds is told. */
export function adviceMessage(hint: Hint, row: ReversalRow | undefined, baseUrl: string): (lateMin: number) => string {
  const { symbol, tf, payload } = hint;
  const side = payload.side === "long" ? "long" : "short";
  const plan = row?.plan;
  const entry = plan?.entry ?? Number(payload.entry);
  const sl = plan?.sl ?? Number(payload.sl);
  const takes = plan?.tp ?? [Number(payload.tp1)];
  const lines = [
    `Вход ${num(entry)} · стоп ${num(sl)} (${((Math.abs(sl - entry) / entry) * 100).toFixed(2)}%)`,
    takes.map((price, i) => `TP${i + 1} ${num(price)}`).join(" · "),
    `Почему: ${[triggerText(row), ...(row?.reasons.slice(0, 3) ?? [])].join(", ")}`,
    adviceHistory(side, row?.history),
  ];
  return (lateMin) => {
    const head = [`<b>${escapeHtml(symbol)}</b>`, tradeWord(side).toUpperCase(), ...late(lateMin)].join(" · ");
    return [`🎯 Рекомендую войти: ${head}`, ...lines.map(escapeHtml), chartLink(symbol, tf, baseUrl)].join("\n");
  };
}

/** The price is back at what it broke. No word of a side to trade: such returns showed no edge on history. */
export function retestMessage(retest: Retest, baseUrl: string): (lateMin: number) => string {
  const { symbol, side, price } = retest;
  const level = retest.kind === "level";
  const parts = [
    `${symbol} ${level ? "15m" : "4h"}`,
    level ? `Ретест пробитого уровня ${num(price)}` : `Ретест пробитой 4ч наклонной ${num(price)} (${touchesText(retest.touches)})`,
    `пробой был ${side === "long" ? "вверх" : "вниз"}`,
  ];
  // a 4h line is the same on every timeframe: its link opens the trader's own
  return (lateMin) => compose("↩️", parts, symbol, level ? "15m" : undefined, baseUrl, lateMin);
}

/** «Просыпается»: how much more than usual the coin trades. No word of a side: on history it went either way. */
export function wokeUpMessage(row: WakingRow, baseUrl: string): (lateMin: number) => string {
  const { symbol, times, hourTurnover, change24hPct, oiChg15mPct, pumps, strong } = row;
  const parts = [
    `${symbol} просыпается`,
    `оборот за час ×${Math.round(times)} от обычного (${formatTurnover(hourTurnover)})`,
    `цена за 24ч ${formatPct(change24hPct)}`,
    ...(oiChg15mPct === null ? [] : [`OI за 15 мин ${formatPct(oiChg15mPct)}`]),
    ...(strong && pumps !== null ? [`склонна к пампам: ${pumpsText(pumps)} за год`] : []),
  ];
  return (lateMin) => compose("🌅", parts, symbol, "5m", baseUrl, lateMin);
}

const coinForms = new Intl.PluralRules("ru-RU");
const COINS: Partial<Record<Intl.LDMLPluralRule, string>> = { one: "монета", few: "монеты" };

/** «Падение вместе с BTC»: the coins of one minute, the deepest first. Every line has the whole trade: there is no time to look it up. */
export function btcFallMessage(hints: readonly Hint[], baseUrl: string): string {
  const coins = Number(hints[0].payload.coins);
  const { exitMin } = DEFAULTS.screener.btcFall;
  return [
    coins === 1 ? "📉 Упала за минуту вместе с BTC" : `📉 Упали за минуту вместе с BTC: ${coins} ${COINS[coinForms.select(coins)] ?? "монет"}${coins > hints.length ? ", самые глубокие" : ""}`,
    ...hints.map(({ symbol, tf, payload: p }) => {
      const link = `<a href="${escapeHtml(baseUrl + chartHref({ symbol, tf }))}"><b>${escapeHtml(symbol)}</b></a>`;
      return `${link} ${Number(p.pct).toFixed(1)}% · вход ${num(p.price)} · тейк ${num(p.take)} · стоп ${num(p.stop)}`;
    }),
    `Лонг по рынку сейчас, выход на тейке или через ${exitMin} мин. Через минуту входить поздно`,
    btcFallHistory(),
  ].join("\n");
}

/** A fired Price Alert: the words of its Hint, and the trader's note. */
export function alertMessage(firing: AlertFiring, baseUrl: string): (lateMin: number) => string {
  const { symbol, tf, note } = firing.alert;
  return (lateMin) => compose("🔔", [alertHint(firing).text, ...(note ? [note] : [])], symbol, tf, baseUrl, lateMin);
}
