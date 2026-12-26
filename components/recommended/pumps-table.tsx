"use client";

import { Fragment, memo } from "react";
import { DEFAULTS } from "@/config/defaults";
import { tickerOf } from "@/lib/assets/search";
import { formatTurnover } from "@/lib/assets/view";
import { plainPrice } from "@/lib/chart/price-format";
import { useNow } from "@/lib/chart/use-now";
import type { PumpLevel, PumpRow, PumpUnlock } from "@/lib/pumps/events";
import { usePumps } from "@/lib/pumps/use-pumps";

const CFG = DEFAULTS.pumps;
// # · symbol · pump · fall · pumps a year · days since · support · resistance · volume (PRD §10.10)
const COLUMNS = "grid grid-cols-[24px_minmax(0,1fr)_48px_48px_58px_44px_76px_76px_48px] items-center gap-2 px-4";

const share = (x: number | null) => (x === null ? "—" : `${Math.round(x * 100)}%`);
const signedPct = (x: number) => `${x > 0 ? "+" : ""}${x.toFixed(1)}%`;
const daysAgo = (days: number) => (days < 1 ? "<1 д" : `${Math.floor(days)} д`);
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** The list is made once an hour: older than this, a refresh did not go through. */
const STALE_MS = 2 * HOUR_MS;
const momentOf = (ms: number) =>
  new Date(ms).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

function LevelCell({ level, testId }: { level: PumpLevel | null; testId: string }) {
  if (!level) return <span className="text-right text-muted-foreground" data-testid={testId}>—</span>;
  return (
    <span className="text-right font-mono tabular-nums" data-testid={testId} title={`${plainPrice(Number(level.price.toPrecision(5)))}, зона ${level.tf === "4h" ? "4ч" : "1д"}, сила ${level.strength} из 10`}>
      {signedPct(level.pct)}
    </span>
  );
}

/** «🔓 3д»: a warning about the risk of a fall; it changes neither the shares nor the order. */
function UnlockMark({ unlock, now }: { unlock: PumpUnlock; now: number }) {
  const days = Math.max(0, Math.floor(unlock.ts / DAY_MS) - Math.floor(now / DAY_MS)); // UTC days, as on the calendars
  const date = new Date(unlock.ts).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", timeZone: "UTC" });
  return (
    <span
      className="ml-1 text-[10px] text-amber-400"
      data-testid="pumps-unlock"
      title={[
        unlock.estimated ? `Разлок ожидается около ${date}: дата рассчитана по ритму прошлых разлоков` : `Разлок ${date}`,
        unlock.sharePct === null ? "" : `, ${unlock.estimated ? "прошлый добавил " : ""}${unlock.sharePct.toFixed(1)}% монет в обращении`,
        unlock.estimated ? "" : ". По контрактам разлока за 2026 год дамп начинался за неделю до него в 22% случаев, в обычные недели в 17%",
      ].join("")}
    >
      🔓 {days === 0 ? "сегодня" : `${unlock.estimated ? "≈" : ""}${days}д`}
    </span>
  );
}

const rowTitle = (r: PumpRow) => [
  r.calm ? "Спокойна: последний памп начался больше 7 дней назад, цена за неделю почти на месте" : "В движении",
  r.change7dPct === null ? null : `за 7 дней ${signedPct(r.change7dPct)}`,
  r.corr === null ? null : `связь с BTC ${r.corr.toFixed(2)}`,
  `оборот за 24 часа ${formatTurnover(r.quoteVolume24h)}`,
].filter(Boolean).join("; ");

/**
 * «Пампы» (PRD §10.10): every coin that pumped at least 3 times in a year, those that pump hard and apart from BTC first. The share
 * of falls stands next to the share of pumps, because the coins that pump most often fall as often.
 */
export const PumpsTable = memo(function PumpsTable({ activeSymbol, onSelect }: { activeSymbol: string; onSelect: (symbol: string) => void }) {
  const { list, failed } = usePumps();
  const now = useNow(60_000);
  const rows = list?.rows ?? [];
  const strong = rows.filter((r) => r.strong).length;
  return (
    <>
      <p className="shrink-0 border-b border-border px-4 py-1.5 text-[11px] text-muted-foreground" data-testid="pumps-note">
        Монеты, которые за год {CFG.minPumps} раза и больше выросли от {CFG.minRise * 100}% за двое суток, из них от {CFG.minExcess * 100} п.п. сверх движения BTC. «Памп» и «Дамп»: как часто
        в похожих случаях с сентября по декабрь 2026 за 7 дней был рост от 30% и падение от 25%. Это не сигнал на вход.
        {list !== null && list.ts > 0 && (
          now - list.ts > STALE_MS
            ? <span className="text-yellow-500" data-testid="pumps-stale"> Данные устарели: они на {momentOf(list.ts)}.</span>
            : ` Данные на ${momentOf(list.ts)}.`
        )}
        {list !== null && list.loaded < list.total && ` История загружена у ${list.loaded} из ${list.total} монет.`}
        {list !== null && list.leftOut > 0 && <span data-testid="pumps-left-out"> Без последних часов и потому не показано монет: {list.leftOut}.</span>}
        {failed && <span className="text-yellow-500"> Сервер не ответил, показан прошлый список.</span>}
      </p>
      <div className={`${COLUMNS} h-7 shrink-0 border-b border-border text-[11px] text-muted-foreground`} role="row">
        <span>#</span>
        <span title="Точка у символа: монета сейчас спокойна. 🔓: сколько дней до разлока, «≈»: дата расчётная. Перед разлоком дампы немного чаще">Символ</span>
        <span className="text-right" title="Доля похожих случаев, после которых за 7 дней был памп">Памп 7д</span>
        <span className="text-right" title="Доля похожих случаев, после которых за 7 дней цена упала на 25% и больше">Дамп 7д</span>
        <span className="text-right" title={`Пампов за год: всего / от ${CFG.strongRisePct}%`}>За год</span>
        <span className="text-right" title="Сколько дней назад начался последний памп">Был</span>
        <span className="text-right" title="До ближайшей зоны поддержки 4ч или 1д">Поддержка</span>
        <span className="text-right" title="До ближайшей зоны сопротивления 4ч или 1д">Сопрот.</span>
        <span className="text-right" title="Средний дневной оборот фьючерса за 7 дней к 30 дням до них">Объём</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" role="table" aria-label="Пампы">
        {rows.map((row, i) => (
          <Fragment key={row.symbol}>
            {(i === 0 || (i === strong && strong > 0)) && (
              <p className="border-b border-border bg-muted/40 px-4 py-1 text-[11px] text-muted-foreground" data-testid="pumps-group">
                {row.strong
                  ? `Сильные и независимые от BTC: от ${CFG.minPumps} пампов на ${CFG.strongRisePct}% и больше · ${strong}`
                  : `Остальные · ${rows.length - strong}`}
              </p>
            )}
            <div
              role="row"
              tabIndex={-1}
              data-testid="pumps-row"
              data-symbol={row.symbol}
              data-calm={row.calm}
              aria-current={row.symbol === activeSymbol ? "true" : undefined}
              onClick={() => onSelect(row.symbol)}
              title={rowTitle(row)}
              className={`${COLUMNS} h-8 cursor-pointer text-xs hover:bg-muted/60 ${row.symbol === activeSymbol ? "bg-accent" : ""}`}
            >
              <span className="font-mono text-muted-foreground tabular-nums">{i + 1}</span>
              <span className="truncate font-medium">{tickerOf(row.symbol)}{row.calm && <span className="ml-1 text-sky-400" aria-label="спокойна">•</span>}{row.unlock && <UnlockMark unlock={row.unlock} now={now} />}</span>
              <span className="text-right font-mono font-semibold tabular-nums" data-testid="pumps-share">{share(row.pumpShare)}</span>
              <span className="text-right font-mono text-red-400 tabular-nums" data-testid="pumps-fall">{share(row.dumpShare)}</span>
              <span className="text-right font-mono tabular-nums">{row.pumps} / {row.bigPumps}</span>
              <span className="text-right font-mono text-muted-foreground tabular-nums">{daysAgo(row.sincePumpDays)}</span>
              <LevelCell level={row.support} testId="pumps-support" />
              <LevelCell level={row.resistance} testId="pumps-resistance" />
              <span className="text-right font-mono tabular-nums">{row.volumeGrowth === null ? "—" : `${row.volumeGrowth.toFixed(1)}×`}</span>
            </div>
          </Fragment>
        ))}
        {rows.length === 0 && (
          <p className="p-4 text-xs text-muted-foreground" data-testid="pumps-empty">
            {failed ? "Сервер не ответил, повтор через минуту" : "Список появится, когда загрузится история свечей. Первая загрузка года занимает около полутора часов"}
          </p>
        )}
      </div>
    </>
  );
});
