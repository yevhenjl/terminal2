"use client";

import { useMemo, useState } from "react";
import { DEFAULTS } from "@/config/defaults";
import { tickerOf } from "@/lib/assets/search";
import { readTopOrder, writeTopOrder } from "@/lib/view-state";
import type { RatingEvent, ScalpRatingRow } from "@/lib/rating/events";
import { byMoveToCost, moveToCost, TOP_ORDERS, type TopOrder } from "@/lib/rating/order";
import { COMPONENT_KEYS, type ComponentKey, type PenaltyCode } from "@/lib/rating/score";

const { freshMin, windowH } = DEFAULTS.rating.side;
// # · symbol · move to costs · SR (number + bar) · ▲/▼ · signal badge · «почему» chips · NATR₅ · spread bps · «ожидание» (PRD §10.6 step 5)
const TOP_COLUMNS = "grid grid-cols-[22px_minmax(0,1fr)_44px_70px_16px_80px_132px_36px_36px_36px] items-center gap-1.5 px-3";

export const COMPONENT_LABEL: Record<ComponentKey, string> = {
  eff: "Направленность (ER₁₂)",
  cost: "Стоимость входа (CR)",
  act: "Активность (RVOL)",
  setup: "Сигнал",
  liq: "Ликвидность (оборот)",
  vol: "Рабочая волатильность (NATR₅)",
  flow: "Деньги (ΔOI 1ч, CVD)",
  ind: "Свой драйвер (RS к BTC)",
};

export const PENALTY_LABEL: Record<PenaltyCode, string> = {
  overheat: "перегрет",
  crowdedFunding: "толпа уже там (funding)",
  fundingSoon: "скоро списание funding",
  chop: "пила (CHOP)",
};

const STATE_LABEL = { preparing: "Готовится", breaking: "Пробой", confirmed: "Подтверждён" } as const;

function signalLabel(signal: ScalpRatingRow["signal"]): string | null {
  if (!signal) return null;
  if (signal.kind === "impulse5m") return "⚡ Импульс";
  return signal.state ? STATE_LABEL[signal.state] : "Пробой";
}

const signedR = (x: number) => `${x > 0 ? "+" : ""}${x.toFixed(2)}`;
const fixed = (x: number | null, digits: number) => (x === null ? "—" : x.toFixed(digits));

const ORDER_LABEL: Record<TopOrder, { label: string; title: string }> = {
  move: { label: "Ход / издержки", title: "Первыми монеты, у которых обычная 5m-свеча больше всего превышает издержки круга" },
  sr: { label: "SR", title: "Первыми монеты с высшим скальп-рейтингом" },
};

/** «▲ держится 12 мин, смен за 4 ч: 5»: the side is where the coin goes now, no advice where it will. */
function sideTitle({ side, sideSince, sideFlips }: ScalpRatingRow, now: number): string {
  const age = sideSince === null ? "" : `, держится ${Math.max(0, Math.floor((now - sideSince) / 60_000))} мин, смен за ${windowH} ч: ${sideFlips}`;
  return `${side === "long" ? "Лонг" : "Шорт"}${age}. Куда монета пойдёт дальше, сторона не подсказывает: на снимках 24–31 декабря 2026 она не угадывала`;
}

/** «Топ для скальпа» (PRD §10.6 step 5): the Universe by move to costs or by Scalp Rating; hovering SR shows its breakdown. */
export function TopTable({ rating, activeSymbol, onSelect }: {
  rating: RatingEvent; activeSymbol: string; onSelect: (symbol: string) => void;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const { warmup, calibrated, gaps, ts } = rating;
  const [order, setOrder] = useState<TopOrder>(readTopOrder);
  const rows = useMemo(() => (order === "move" ? byMoveToCost(rating.rows) : rating.rows).slice(0, DEFAULTS.rating.showTop), [order, rating.rows]);
  const choose = (next: TopOrder) => { setOrder(next); writeTopOrder(next); };
  const hoveredRow = hovered === null ? null : rows.find((r) => r.symbol === hovered) ?? null;
  const warming = warmup.ready < warmup.total;
  return (
    <>
      {warming && (
        <p className="shrink-0 border-b border-border px-4 py-1 text-[11px] text-yellow-500" data-testid="top-warmup">
          прогрев: {warmup.ready} из {warmup.total} монет готовы, остальные без скальп-рейтинга
        </p>
      )}
      {gaps.length > 0 && (
        <p className="shrink-0 border-b border-border px-4 py-1 text-[11px] text-yellow-500" data-testid="top-gaps">
          нет данных: {gaps.map((g) => GAP_LABEL[g]).join("; ")}
        </p>
      )}
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-1 text-[11px] text-muted-foreground" role="group" aria-label="Порядок списка">
        <span className="mr-1">Первыми:</span>
        {TOP_ORDERS.map((id) => (
          <button
            key={id} type="button" aria-pressed={order === id} title={ORDER_LABEL[id].title} data-testid={`top-order-${id}`} onClick={() => choose(id)}
            className={`rounded px-1.5 py-0.5 ${order === id ? "bg-muted text-foreground" : "hover:text-foreground"}`}
          >
            {ORDER_LABEL[id].label}
          </button>
        ))}
        {!calibrated && (
          <span className="text-[10px] text-yellow-500" data-testid="sr-uncalibrated" title="Веса рейтинга не прошли проверку бэктестом: подобрать их можно на странице «Бэктест»">
            не откалиброван
          </span>
        )}
        <span className="ml-auto">Список говорит, где есть ход, а не куда он пойдёт</span>
      </div>
      <div className={`${TOP_COLUMNS} h-7 shrink-0 border-b border-border text-[11px] text-muted-foreground`} role="row">
        <span>#</span>
        <span>Символ</span>
        <span className="text-right" title="Обычная 5m-свеча (NATR₅) к издержкам круга: комиссии и спреду. Меньше 2× сделка на минуты по рынку редко окупается">Ход/изд</span>
        <span title="Скальп-рейтинг 0–100: шанс предсказуемого движения на 5m при низкой стоимости входа">
          SR
        </span>
        <span />
        <span>Сигнал</span>
        <span>Почему</span>
        <span className="text-right" title="NATR(14) на 5m, %">NATR₅</span>
        <span className="text-right" title="Медиана спреда за 5 минут, bps">Спред</span>
        <span className="text-right" title="Средний R после издержек и доля успехов у этого дециля SR в калибровке, которую вы применили. Приблизительно: в истории нет спреда и funding, а в живом SR они есть">Ожид.</span>
      </div>
      <div className="relative min-h-0 flex-1">
        <div className="h-full overflow-y-auto" role="table" aria-label="Топ для скальпа">
          {rows.map((row, i) => {
            const move = moveToCost(row);
            const fresh = row.sideSince !== null && ts - row.sideSince < freshMin * 60_000;
            const tone = row.side === "long" ? "text-emerald-400" : "text-red-400";
            const badge = signalLabel(row.signal);
            return (
              <div
                key={row.symbol}
                role="row"
                tabIndex={-1}
                data-testid="top-row"
                data-symbol={row.symbol}
                aria-current={row.symbol === activeSymbol ? "true" : undefined}
                onClick={() => onSelect(row.symbol)}
                className={`${TOP_COLUMNS} h-8 cursor-pointer text-xs hover:bg-muted/60 ${row.symbol === activeSymbol ? "bg-accent" : ""}`}
              >
                <span className="font-mono text-muted-foreground tabular-nums">{i + 1}</span>
                <span className="truncate font-medium">{tickerOf(row.symbol)}</span>
                <span className={`text-right font-mono font-semibold tabular-nums ${move !== null && move < 2 ? "text-muted-foreground" : ""}`} data-testid="top-move">
                  {move === null ? "—" : `${move.toFixed(1)}×`}
                </span>
                <span
                  className="flex items-center gap-1 rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  data-testid="top-sr"
                  tabIndex={0}
                  aria-label={`SR ${Math.round(row.sr)}, раскладка`}
                  aria-describedby={hovered === row.symbol ? "sr-breakdown" : undefined}
                  onMouseEnter={() => setHovered(row.symbol)}
                  onMouseLeave={() => setHovered((h) => (h === row.symbol ? null : h))}
                  onFocus={() => setHovered(row.symbol)}
                  onBlur={() => setHovered((h) => (h === row.symbol ? null : h))}
                >
                  <span className="w-7 text-right font-mono font-semibold tabular-nums">{Math.round(row.sr)}</span>
                  <span className="h-1.5 flex-1 rounded-full bg-muted" aria-hidden>
                    <span className="block h-full rounded-full bg-sky-500" style={{ width: `${Math.min(100, Math.max(0, row.sr))}%` }} />
                  </span>
                </span>
                <span className={fresh ? "text-muted-foreground" : tone} data-testid="top-side" data-fresh={fresh} title={sideTitle(row, ts)}>
                  {row.side === "long" ? "▲" : "▼"}
                </span>
                <span className={`truncate text-[11px] ${badge ? tone : "text-muted-foreground"}`} data-testid="top-signal">
                  {badge ?? "—"}
                  {row.signal?.strength !== undefined && <span className="ml-1 font-mono">{row.signal.strength}</span>}
                </span>
                <span className="flex min-w-0 gap-1 overflow-hidden" data-testid="top-reasons">
                  {row.reasons.map((r) => (
                    <span key={r} className="shrink-0 rounded bg-muted px-1 text-[10px] text-muted-foreground">{r}</span>
                  ))}
                </span>
                <span className="text-right font-mono tabular-nums">{fixed(row.features.natr5, 2)}</span>
                <span className="text-right font-mono tabular-nums">{fixed(row.features.spreadBps, 1)}</span>
                <span className="text-right font-mono leading-tight text-muted-foreground tabular-nums" data-testid="top-expectancy">
                  {row.expectancyR === null ? "—" : signedR(row.expectancyR)}
                  {row.hitRate !== null && <span className="block text-[10px]">{Math.round(row.hitRate * 100)}%</span>}
                </span>
              </div>
            );
          })}
          {rows.length === 0 && (
            <p className="p-4 text-xs text-muted-foreground" data-testid="top-empty">
              {warming ? "Рейтинг появится, когда монеты прогреются" : "Сейчас нет монет, прошедших фильтры рейтинга"}
            </p>
          )}
        </div>
        {hoveredRow && <Breakdown row={hoveredRow} />}
      </div>
    </>
  );
}

/** The SR breakdown of one row (PRD §10.6 step 5): every component with its weight share and points, then the penalties. */
function Breakdown({ row }: { row: ScalpRatingRow }) {
  return (
    <div
      role="tooltip"
      id="sr-breakdown"
      data-testid="sr-breakdown"
      className="pointer-events-none absolute inset-x-3 bottom-2 rounded-md border border-border bg-popover p-2 text-[11px] shadow-lg"
    >
      <div className="mb-1 flex justify-between font-medium">
        <span>{tickerOf(row.symbol)} · {row.side === "long" ? "▲ лонг" : "▼ шорт"} · направление: {DSOURCE[row.dSource]}</span>
        <span className="font-mono">SR {row.sr.toFixed(1)} (сейчас {row.srRaw.toFixed(1)})</span>
      </div>
      {COMPONENT_KEYS.map((k) => {
        const c = row.components[k];
        return (
          <div key={k} className="flex justify-between" data-testid={`sr-component-${k}`}>
            <span className={c === undefined ? "text-muted-foreground" : ""}>{COMPONENT_LABEL[k]}</span>
            <span className="font-mono tabular-nums">
              {c === undefined ? "нет данных, вес перераспределён" : `${c.toFixed(2)} → +${(row.points[k] ?? 0).toFixed(1)}`}
            </span>
          </div>
        );
      })}
      {row.penalties.map((p) => (
        <div key={p.code} className="flex justify-between text-red-400" data-testid={`sr-penalty-${p.code}`}>
          <span>Штраф: {PENALTY_LABEL[p.code]}</span>
          <span className="font-mono tabular-nums">−{p.points}</span>
        </div>
      ))}
      <p className="mt-1 text-[10px] text-muted-foreground">
        Баллы — текущий пересчёт («сейчас»); SR в списке сглажен (EMA α 0,3), чтобы порядок не прыгал.
      </p>
    </div>
  );
}

const GAP_LABEL: Record<RatingEvent["gaps"][number], string> = {
  spread: "спред (фильтр по спреду и стоимость входа не учитываются)",
  funding: "funding (штрафы за funding не применяются)",
};

const DSOURCE: Record<ScalpRatingRow["dSource"], string> = {
  signal: "по сигналу",
  reversalSetup: "по плану разворота",
  hourReturn: "по движению за час",
};
