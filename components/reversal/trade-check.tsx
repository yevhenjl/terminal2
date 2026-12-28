"use client";

import { DEFAULTS } from "@/config/defaults";
import { plainPrice } from "@/lib/chart/price-format";
import { tradeContextText } from "@/lib/levels/structure";
import { checkTrade, type CheckLevel, type TradeChecks } from "@/lib/reversal/trade-check";
import { useMarginTiers } from "@/lib/reversal/use-margin-tiers";
import { useTradeContext, useWorstMinute } from "@/lib/reversal/use-trade-context";
import { lossText, riskText, totalRisk } from "@/lib/trades/open-risk";
import { useOpenPlans } from "@/lib/trades/use-open-plans";
import type { ReversalPlan } from "@/lib/types";

const { noise: NOISE, jump: JUMP } = DEFAULTS.reversal.check;
const TONE: Record<CheckLevel, { text: string; dot: string; word: string }> = {
  ok: { text: "", dot: "bg-emerald-400", word: "в норме" },
  warn: { text: "text-yellow-400", dot: "bg-yellow-400", word: "внимание" },
  bad: { text: "font-semibold text-red-400", dot: "bg-red-400", word: "опасно" },
};

// below 1% with two decimals: 0.96% is not the 1% of the border
const percent = (share: number) => `${Number((share * 100).toFixed(share < 0.01 ? 2 : 1))}%`;
const usdt = (value: number) => value.toFixed(value < 10 ? 1 : 0);
const JUMP_TITLE = "Почти все стопы исполняются около своей цены. Но у монет с резкими минутами цена иногда перескакивает стоп. " +
  "Частота примерная: 214 стопов 34 монет, 25–27 декабря 2026, прыжков всего 6, то есть от 1 из 100 до 1 из 26";

const TOTAL_TITLE = "Планы из журнала, которые ещё идут или ждут лимит, вместе с этим. После TP1 план не считается: стоп в безубытке. " +
  "За рост или падение BTC: β монеты от 0,5. Такие стопы приходят вместе: на истории 29 монет (стоп 1,5 ATR 15m, тейк 2R, до 6 часов) " +
  "он срабатывал в 58% сделок, а если уже сработал у другой сделки в ту же сторону, то в 74%";

/** «Проверка» of a plan as it is drawn, dragged lines included. It only warns: nothing is hidden or forbidden by it. */
export function TradeCheck({ plan, symbol, depositUsdt, recorded = false }: {
  plan: ReversalPlan; symbol: string; depositUsdt: number;
  /** The plan is in «Журнал» already: its risk is one of the open ones. */
  recorded?: boolean;
}) {
  const tiers = useMarginTiers(symbol);
  const context = useTradeContext(symbol, plan.entryT, plan.entry);
  const worst = useWorstMinute(symbol, plan.entryT, plan.side);
  const { noise, jump, margin, costs, tp1 } = checkTrade(plan, { tiers: tiers ?? null, depositUsdt, worst: worst ?? null });
  const journal = useOpenPlans(symbol, recorded);
  const total = journal && totalRisk([...journal.open, ...(recorded ? [] : [{ side: plan.side, riskUsdt: plan.riskUsdt, beta: journal.beta }])], depositUsdt);
  return (
    <dl className="grid grid-cols-[64px_minmax(0,1fr)] gap-x-2 border-t border-border/60 pt-1.5 tabular-nums" aria-label="Проверка сделки" data-testid="trade-check">
      <Row name="Шум" testId="check-noise" level={noise.level}>{noiseText(noise)}</Row>
      <Row name="Прыжок" testId="check-jump" level={jump.level} title={JUMP_TITLE}>{worst === undefined ? "загружаю свечи…" : jumpText(jump, plan.riskUsdt)}</Row>
      <Row name="Маржа" testId="check-margin" level={margin.level}>{tiers === undefined ? "загружаю данные Binance…" : marginText(margin)}</Row>
      <Row name="Всего" testId="check-total" level={total?.level ?? "warn"} title={TOTAL_TITLE}>
        {journal === undefined ? "загружаю журнал…" : !total ? "нет данных: журнал не загружен"
          : total.plans === 0 ? "под риском планов нет" : total.plans === 1 && !recorded ? `только этот план: ${lossText(total)}` : `все стопы сразу: ${riskText(total)}`}
      </Row>
      <Row name="Затраты" testId="check-costs" level={costs.level}>{costsText(costs)}</Row>
      <Row name={plan.exit === "single" ? "TP" : "TP1"} testId="check-tp1" level={tp1.level}>{tp1Text(tp1)}</Row>
      {/* where the entry stands, no judgement: on history it told nothing of the result */}
      <dt className="text-muted-foreground">Контекст</dt>
      <dd className="text-muted-foreground" title="Сторона последнего слома структуры на D1 и 4ч, место входа в диапазоне 72 часов. На истории преимущества нет" data-testid="check-context">
        {context === undefined ? "загружаю свечи…" : context === null ? "нет данных: свечи не загрузились" : tradeContextText(context, plan.side)}
      </dd>
    </dl>
  );
}

function Row({ name, testId, level, title, children }: { name: string; testId: string; level: CheckLevel; title?: string; children: React.ReactNode }) {
  const tone = TONE[level];
  return (
    <>
      <dt className="flex items-baseline gap-1 text-muted-foreground">
        <span className={`inline-block size-1.5 shrink-0 rounded-full ${tone.dot}`} role="img" aria-label={tone.word} />
        {name}
      </dt>
      <dd className={tone.text} title={title} data-testid={testId} data-level={level}>{children}</dd>
    </>
  );
}

function noiseText({ level, ratio, quietFrom }: TradeChecks["noise"]): string {
  if (ratio === null) return "нет данных: мало 1m-свечей до входа";
  const size = `${ratio.toFixed(1)} минутной свечи`;
  if (level === "ok") return `стоп ${size}`;
  return `${level === "bad" ? "стоп внутри шума" : "стоп близко"}: ${size}, нужно от ${NOISE.ok} (${plainPrice(quietFrom!)})`;
}

function jumpText({ level, worst, price, lossUsdt }: TradeChecks["jump"], riskUsdt: number): string {
  if (worst === null) return "нет данных: мало 1m-свечей за сутки до входа";
  const limit = `${percent(JUMP.minute)} против сделки`;
  if (level === "ok") return `за сутки не было минут резче ${limit} (до ${percent(worst)})`;
  return `была минута ${percent(worst)} против: 1 из ${JUMP.oneIn} стопов хуже на ${percent(JUMP.past)} и больше (от ${plainPrice(price)}), убыток от ${usdt(lossUsdt)} USDT вместо ${riskUsdt}`;
}

function marginText({ level, safe, needed }: TradeChecks["margin"]): string {
  if (safe === null) return "нет данных Binance о ликвидации";
  if (needed === null) return `изолированная: плечо до ×${safe}; депозит не задан`;
  return level === "bad"
    ? `изолированная: нужно ×${needed}, а с ×${safe + 1} ликвидация раньше стопа`
    : `изолированная: плечо до ×${safe}, нужно от ×${needed}`;
}

function costsText({ level, share, hitRate }: TradeChecks["costs"]): string {
  const part = `издержки ${Math.round(share * 100)}% стопа`;
  if (level === "ok") return part;
  return hitRate >= 1 ? `${part}: тейк 1:1 не окупит их никогда` : `${part}: при тейке 1:1 нужно ${Math.round(hitRate * 100)}% удачных`;
}

function tp1Text({ level, needed, chance }: TradeChecks["tp1"]): string {
  if (level === "bad") return "ближе издержек: не окупит их никогда";
  return `${level === "warn" ? "ближе стопа: " : ""}нужно ${Math.round(needed * 100)}% сделок, случайный вход даёт ${Math.round(chance * 100)}%`;
}
