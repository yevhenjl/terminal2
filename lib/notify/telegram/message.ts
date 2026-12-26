import type { AlertFiring } from "@/lib/alerts/events";
import { chartHref } from "@/lib/chart/chart-link";
import { alertHint } from "@/lib/hints/derived";
import { num } from "@/lib/hints/texts";
import { touchesText } from "@/lib/levels/sloping";
import type { Retest } from "@/lib/screener/retest";
import type { Hint, Severity, TF } from "@/lib/types";

const ICON: Record<Severity, string> = { info: "ℹ️", warning: "⚠️", critical: "⚡" };

const ESCAPED: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
/** Text for Telegram's HTML parse mode. */
export const escapeHtml = (text: string): string => text.replace(/[&<>"]/g, (c) => ESCAPED[c]);

/** One line and, under it, the link to the chart (PRD §13.2). `parts` is plain text. */
function compose(icon: string, parts: readonly string[], symbol: string, tf: TF | undefined, baseUrl: string, lateMin: number): string {
  const line = [...parts, ...(lateMin > 0 ? [`${lateMin} мин назад`] : [])].map(escapeHtml).join(" · ").replace(symbol, `<b>${symbol}</b>`);
  return `${icon} ${line}\n<a href="${escapeHtml(baseUrl + chartHref({ symbol, tf }))}">Открыть график</a>`;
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

/** The price is back at what it broke. No word of a side to trade: such returns showed no edge on history. */
export function retestMessage(retest: Retest, baseUrl: string): (lateMin: number) => string {
  const { symbol, side, price } = retest;
  const level = retest.kind === "level";
  const parts = [
    `${symbol} ${level ? "15m" : "4h"}`,
    level ? `Ретест пробитого уровня ${num(price)}` : `Ретест пробитой 4ч наклонной ${num(price)} (${touchesText(retest.touches)})`,
    `пробой был ${side === "long" ? "вверх" : "вниз"}`,
  ];
  // the chart has no 4h: a line's link opens the trader's own timeframe
  return (lateMin) => compose("↩️", parts, symbol, level ? "15m" : undefined, baseUrl, lateMin);
}

/** A fired Price Alert: the words of its Hint, and the trader's note. */
export function alertMessage(firing: AlertFiring, baseUrl: string): (lateMin: number) => string {
  const { symbol, tf, note } = firing.alert;
  return (lateMin) => compose("🔔", [alertHint(firing).text, ...(note ? [note] : [])], symbol, tf, baseUrl, lateMin);
}
