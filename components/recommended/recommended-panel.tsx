"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SignalHistoryLine } from "@/components/signals/signal-history-line";
import { tickerOf } from "@/lib/assets/search";
import { formatPct } from "@/lib/assets/view";
import { useNow } from "@/lib/chart/use-now";
import type { InPlayEvent } from "@/lib/in-play/events";
import type { WakingEvent } from "@/lib/waking/events";
import type { RatingEvent } from "@/lib/rating/events";
import type { ReversalRow } from "@/lib/reversal/events";
import { REVERSAL_LABEL, reversalTone, tradeWord } from "@/lib/reversal/labels";
import type { BreakoutRow, HourMoveRow, ImpulseRow, WarmupStatus } from "@/lib/screener/events";
import type { SignalHistories } from "@/lib/signals/history";
import { splitPacks } from "@/lib/signals/breakout-packs";
import { minutesAgo, movePct, rowSr, sortBreakouts, sortImpulses } from "@/lib/signals/signal-store";
import type { Side, TF } from "@/lib/types";
import { InPlayTable } from "./in-play-table";
import { PumpsTable } from "./pumps-table";
import { TopTable } from "./top-table";
import { WakingTable } from "./waking-table";

export type RecommendedTab = "top" | "inPlay" | "waking" | "pumps" | "impulse" | "breakoutLong" | "breakoutShort";

const NO_MOVES: readonly HourMoveRow[] = [];
const NO_RATING: RatingEvent = { ts: 0, rows: [], scores: {}, betas: {}, warmup: { ready: 0, total: 0 }, calibrated: false, gaps: [] };

export interface RecommendedPanelProps {
  impulses: readonly ImpulseRow[];
  /** «10% за час», on the Impulse tab under a mark of their own. */
  hourMoves?: readonly HourMoveRow[];
  breakouts?: readonly BreakoutRow[];
  /** Reversal Setups, for the «Разворот» column of the Impulse tab. */
  reversals?: readonly ReversalRow[];
  warmup?: WarmupStatus;
  /** «Топ для скальпа»: the last Scalp Rating recalculation. */
  rating?: RatingEvent;
  /** «Монеты в игре»; null until the server has the 24h numbers. */
  inPlay?: InPlayEvent | null;
  /** «Просыпаются»; null until the server has made the first list. */
  waking?: WakingEvent | null;
  /** What the Signals gave in the backtests, over the Impulse and Breakout tables; undefined while it loads. */
  history?: SignalHistories;
  activeSymbol: string;
  onSelect: (symbol: string) => void;
  /** An Impulse row: opens the symbol with the plan of its Reversal Setup shown (PRD §10.2); `onSelect` when absent. */
  onOpenImpulse?: (symbol: string) => void;
  /** A Breakout row: click opens the symbol on 5m with the level drawn, double-click on 15m (PRD §10.4). */
  onOpenBreakout?: (row: BreakoutRow, tf: TF) => void;
  onClose: () => void;
  /** The tab shown first (default «Топ для скальпа», PRD §10.6). */
  initialTab?: RecommendedTab;
}

// One entry per grid column: symbol · direction · M₅ · R₅ · RVOL · ΔOI 15 min · reversal · SR · signal time (PRD §10.2)
const IMPULSE_COLUMNS = "grid grid-cols-[minmax(0,1fr)_52px_56px_56px_40px_72px_76px_24px_110px] items-center gap-1.5 px-3";
// symbol · status · level · distance (% and ATR) · RVOL · ΔOI 45 min · strength · SR · time (PRD §10.3; sorted by SR)
const BREAKOUT_COLUMNS = "grid grid-cols-[minmax(0,1fr)_88px_72px_92px_40px_56px_36px_32px_44px] items-center gap-2 px-4";

const SR_TITLE = "Скальп-рейтинг монеты 0–100 (сглаженный); «—» — без рейтинга в эту сторону (прогрев, отсеяна фильтрами или оценена в другую сторону)";

type Scores = RatingEvent["scores"];

const rules = new Intl.PluralRules("ru-RU");
const COINS: Partial<Record<Intl.LDMLPluralRule, string>> = { one: "монета", few: "монеты" };
const coinsText = (n: number) => `${n} ${COINS[rules.select(n)] ?? "монет"}`;

/** SR cell of a signal row: the symbol's smoothed SR, or «—». */
function SrCell({ sr }: { sr: number | undefined }) {
  return (
    <span className="text-right font-mono font-semibold tabular-nums" data-testid="signal-sr" title={SR_TITLE}>
      {sr === undefined ? "—" : Math.round(sr)}
    </span>
  );
}

const oiTone = (pct: number | null) =>
  pct === null ? "text-muted-foreground" : pct > 0 ? "text-emerald-400" : pct < 0 ? "text-red-400" : "";

const timeOf = (ms: number) =>
  new Date(ms).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

const shortTime = (ms: number) => new Date(ms).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", hour12: false });

const formatRvol = (x: number | null) => (x === null ? "—" : `${x.toFixed(1)}×`);

/** Up to 6 significant digits, so a level of BTC and of a meme coin both read naturally. */
const formatLevel = (x: number) => (x >= 1000 ? x.toFixed(1) : Number(x.toPrecision(6)).toString());

const signed = (x: number, digits: number) => `${x > 0 ? "+" : ""}${x.toFixed(digits)}`;

export const BREAKOUT_STATE_LABEL: Record<BreakoutRow["state"], string> = {
  preparing: "Готовится",
  breaking: "Пробой",
  confirmed: "Подтверждён",
  failed: "Ложный пробой",
  expired: "Завершён",
};

const stateTone = (row: BreakoutRow) => {
  if (row.state === "failed") return "text-muted-foreground line-through";
  if (row.state === "preparing") return "text-yellow-400";
  return row.side === "long" ? "text-emerald-400" : "text-red-400";
};

function reversalTitle({ state, side, e, reasons, oneMinute }: ReversalRow): string {
  const trade = tradeWord(side);
  const what = { trendAlive: "против движения не входить", exhaustion: `ждите слом структуры, потом ${trade}`, trigger: trade, cancelled: `${trade} отменён` }[state];
  // only the symbols past the cap stay without the candles while they wait for the Trigger
  const blind = state === "exhaustion" && oneMinute === "none" ? "; нет 1m данных" : "";
  return `${REVERSAL_LABEL[state]}: ${what}${blind}. Оценка истощения E ${Math.round(e)} из 100${reasons.length > 0 ? `: ${reasons.join(", ")}` : ""}`;
}

/** State of the symbol's Reversal Setup and its E (PRD §10.2, §10.7), or «—». */
function ReversalCell({ row }: { row: ReversalRow | undefined }) {
  if (!row) return <span className="text-muted-foreground" data-testid="impulse-reversal">—</span>;
  return (
    <span className={`truncate text-[11px] ${reversalTone(row)}`} data-testid="impulse-reversal" data-state={row.state} title={reversalTitle(row)}>
      {REVERSAL_LABEL[row.state]}{row.state !== "cancelled" && ` ${Math.round(row.e)}`}
    </span>
  );
}

/**
 * «Рекомендуемые» (PRD §4, §10.4, §10.6): a 640 px panel sliding over the chart with the «Топ для скальпа» (opens by
 * default), «Монеты в игре», «Просыпаются», «Пампы», «Пробой ЛОНГ», «Пробой ШОРТ» and «Импульс ≥5%/5m» tabs. A row click opens the symbol and leaves the panel
 * open; Esc or `R` close it.
 */
export function RecommendedPanel({
  impulses, hourMoves = NO_MOVES, breakouts = [], reversals = [], warmup, rating = NO_RATING, inPlay = null, waking = null, history, activeSymbol, onSelect, onOpenImpulse = onSelect, onOpenBreakout, onClose, initialTab = "top",
}: RecommendedPanelProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);
  const [tab, setTab] = useState<RecommendedTab>(initialTab);
  // the panel renders every second for «сигнал X мин назад»: the 400 rows of «Пампы» must not, so their callback never changes
  const latestSelect = useRef(onSelect);
  useEffect(() => { latestSelect.current = onSelect; });
  const selectPump = useCallback((symbol: string) => latestSelect.current(symbol), []);
  const impulseRows = useMemo(() => sortImpulses<ImpulseRow | HourMoveRow>([...impulses, ...hourMoves]), [impulses, hourMoves]);
  const scores = rating.scores;
  const longRows = useMemo(() => sortBreakouts(breakouts, "long", scores), [breakouts, scores]);
  const shortRows = useMemo(() => sortBreakouts(breakouts, "short", scores), [breakouts, scores]);
  const now = useNow(); // «сигнал X мин назад»

  const tabs: { id: RecommendedTab; label: string; count: number }[] = [
    { id: "top", label: "Топ для скальпа", count: 0 },
    { id: "inPlay", label: "Монеты в игре", count: 0 },
    { id: "waking", label: "Просыпаются", count: waking?.rows.length ?? 0 },
    { id: "pumps", label: "Пампы", count: 0 },
    { id: "breakoutLong", label: "Пробой ЛОНГ", count: longRows.length },
    { id: "breakoutShort", label: "Пробой ШОРТ", count: shortRows.length },
    { id: "impulse", label: "Импульс ≥5%/5m", count: impulseRows.length },
  ];

  return (
    <section
      className="absolute inset-y-0 right-0 z-20 flex w-[640px] max-w-full flex-col border-l border-border bg-background shadow-lg"
      data-testid="recommended-panel"
      aria-label="Рекомендуемые"
    >
      <header className="flex h-10 shrink-0 items-center justify-between border-b border-border px-4">
        <h2 className="text-sm font-semibold">Рекомендуемые</h2>
        <button type="button" onClick={onClose} className="text-xs text-muted-foreground hover:text-foreground" aria-label="Закрыть">
          Esc
        </button>
      </header>
      <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-1 border-b border-border px-2 text-xs" role="tablist" aria-label="Вкладки рекомендуемых">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            data-testid={`recommended-tab-${t.id}`}
            onClick={() => setTab(t.id)}
            className={`rounded-md px-2 py-1 ${tab === t.id ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"}`}
          >
            {t.label}{t.count > 0 ? ` ${t.count}` : ""}
          </button>
        ))}
      </div>
      {history && tab !== "top" && tab !== "inPlay" && tab !== "waking" && tab !== "pumps" && (
        <p className="shrink-0 border-b border-border px-4 py-1">
          <SignalHistoryLine
            history={tab === "impulse" ? history.impulse5m : history.breakout15m} label={tab === "impulse" ? undefined : "Подтверждённый Пробой на истории"}
          />
        </p>
      )}
      {tab === "top" ? (
        <TopTable rating={rating} activeSymbol={activeSymbol} onSelect={onSelect} />
      ) : tab === "inPlay" ? (
        <InPlayTable inPlay={inPlay} activeSymbol={activeSymbol} onSelect={onSelect} />
      ) : tab === "waking" ? (
        <WakingTable waking={waking} activeSymbol={activeSymbol} onSelect={onSelect} />
      ) : tab === "pumps" ? (
        <PumpsTable activeSymbol={activeSymbol} onSelect={selectPump} />
      ) : tab === "impulse" ? (
        <ImpulseTable rows={impulseRows} reversals={reversals} scores={scores} now={now} activeSymbol={activeSymbol} onOpen={(row) => ("m60Pct" in row ? onSelect : onOpenImpulse)(row.symbol)} />
      ) : (
        <BreakoutTable
          side={tab === "breakoutLong" ? "long" : "short"}
          rows={tab === "breakoutLong" ? longRows : shortRows}
          warmup={warmup}
          scores={scores}
          activeSymbol={activeSymbol}
          onOpen={(row, tf) => (onOpenBreakout ? onOpenBreakout(row, tf) : onSelect(row.symbol))}
        />
      )}
    </section>
  );
}

function ImpulseTable({ rows, reversals, scores, now, activeSymbol, onOpen }: {
  rows: (ImpulseRow | HourMoveRow)[]; reversals: readonly ReversalRow[]; scores: Scores; now: number; activeSymbol: string; onOpen: (row: ImpulseRow | HourMoveRow) => void;
}) {
  return (
    <>
      <div className={`${IMPULSE_COLUMNS} h-7 shrink-0 border-b border-border text-[11px] text-muted-foreground`} role="row">
        <span>Символ</span>
        <span title="Направление">Напр.</span>
        <span className="text-right" title="Ход за 5 минут; у строк «1ч» — за 60 минут">M₅</span>
        <span className="text-right">R₅</span>
        <span className="text-right" title="Объём текущей 5m-свечи (прогноз к закрытию) к среднему за 20 свечей">RVOL</span>
        <span className="text-right" title="Изменение открытого интереса на Bybit за 15 минут">ΔOI 15м</span>
        <span title="Разворот: состояние и оценка истощения E, 0–100">Разворот</span>
        <span className="text-right" title={SR_TITLE}>SR</span>
        <span className="text-right">Время сигнала</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" role="table" aria-label="Импульс ≥5%/5m">
        {rows.map((row) => {
          const tail = row.state === "tail";
          const hour = "m60Pct" in row;
          const color = tail ? "text-muted-foreground" : row.side === "long" ? "text-emerald-400" : "text-red-400";
          return (
            <div
              key={row.symbol}
              role="row"
              tabIndex={-1}
              data-testid={hour ? "hour-move-row" : "impulse-row"}
              data-symbol={row.symbol}
              data-state={row.state}
              aria-current={row.symbol === activeSymbol ? "true" : undefined}
              onClick={() => onOpen(row)}
              className={`${IMPULSE_COLUMNS} h-8 cursor-pointer text-xs hover:bg-muted/60 ${row.symbol === activeSymbol ? "bg-accent" : ""} ${tail ? "opacity-60" : ""}`}
            >
              <span className="truncate font-medium">
                {hour ? <span className="font-normal text-sky-400" title="Ход от 10% за час. За следующий час в ту же сторону прошли дальше BTC 45 из 100 таких монет (октябрь и ноябрь 2026). В среднем около нуля, поэтому и против хода это не вход">1ч</span> : "⚡"} {tickerOf(row.symbol)}
              </span>
              <span className={color}>{row.side === "long" ? "▲ вверх" : "▼ вниз"}</span>
              <span className={`text-right font-mono tabular-nums ${color}`}>{formatPct(movePct(row))}</span>
              <span className="text-right font-mono text-muted-foreground tabular-nums">{hour ? "—" : formatPct(row.r5Pct)}</span>
              <span className="text-right font-mono tabular-nums" data-testid="impulse-rvol">{formatRvol(hour ? null : row.rvol5m)}</span>
              <span className={`text-right font-mono tabular-nums ${oiTone(row.oiChg15mPct)}`} data-testid="impulse-oi">
                {row.oiChg15mPct === null ? "нет данных" : formatPct(row.oiChg15mPct)}
              </span>
              <ReversalCell row={reversals.find((r) => r.symbol === row.symbol)} />
              <SrCell sr={rowSr(scores, row.symbol, row.side)} />
              <span className={`text-right text-muted-foreground tabular-nums ${tail ? "text-[11px]" : "font-mono"}`} title={timeOf(row.since)}>
                {tail ? `сигнал ${minutesAgo(row.since, now || row.since)} мин назад` : timeOf(row.since)}
              </span>
            </div>
          );
        })}
        {rows.length === 0 && (
          <p className="p-4 text-xs text-muted-foreground" data-testid="impulse-empty">
            Сейчас нет монет, прошедших ≥5% за 5 минут или ≥10% за час
          </p>
        )}
      </div>
    </>
  );
}

function BreakoutTable({ side, rows, warmup, scores, activeSymbol, onOpen }: {
  side: Side; rows: BreakoutRow[]; warmup?: WarmupStatus; scores: Scores; activeSymbol: string;
  onOpen: (row: BreakoutRow, tf: TF) => void;
}) {
  const { own, packs } = useMemo(() => splitPacks(rows), [rows]);
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const toggle = (t: number) => setOpened((was) => (was.has(t) ? new Set([...was].filter((x) => x !== t)) : new Set([...was, t])));
  const rowOf = (row: BreakoutRow) => (
    <div
      key={row.symbol}
      role="row"
      tabIndex={-1}
      data-testid="breakout-row"
      data-symbol={row.symbol}
      data-state={row.state}
      aria-current={row.symbol === activeSymbol ? "true" : undefined}
      // the second click of a double click is not a new 5m open: the double click itself opens 15m
      onClick={(e) => { if (e.detail <= 1) onOpen(row, "5m"); }}
      onDoubleClick={() => onOpen(row, "15m")}
      title="Клик — 5m с уровнем пробоя, двойной клик — 15m"
      className={`${BREAKOUT_COLUMNS} h-8 cursor-pointer text-xs hover:bg-muted/60 ${row.symbol === activeSymbol ? "bg-accent" : ""} ${row.state === "failed" ? "opacity-60" : ""}`}
    >
      <span className="truncate font-medium">{side === "long" ? "▲" : "▼"} {tickerOf(row.symbol)}</span>
      <span className={`truncate ${stateTone(row)}`} data-testid="breakout-state">
        {BREAKOUT_STATE_LABEL[row.state]}
        {row.overheated && <span className="ml-1 text-orange-400" title="Тело пробойной свечи больше 3 ATR: вход вдогонку обычно хуже">перегрет</span>}
      </span>
      <span className="text-right font-mono tabular-nums" data-testid="breakout-level">{formatLevel(row.level)}</span>
      <span className="text-right font-mono tabular-nums text-muted-foreground">
        {signed(row.distPct, 2)}% · {signed(row.distAtr, 2)}
      </span>
      <span className="text-right font-mono tabular-nums">{formatRvol(row.rvol)}</span>
      <span className={`text-right font-mono tabular-nums ${oiTone(row.oiChg3Pct)}`}>
        {row.oiChg3Pct === null ? "—" : formatPct(row.oiChg3Pct)}
      </span>
      <span className="text-right font-mono tabular-nums" data-testid="breakout-strength">{row.strength}</span>
      <SrCell sr={rowSr(scores, row.symbol, row.side)} />
      <span className="text-right font-mono text-muted-foreground tabular-nums" title={timeOf(row.since)}>{shortTime(row.stateSince)}</span>
    </div>
  );
  const warming = warmup !== undefined && warmup.ready < warmup.total;
  return (
    <>
      {warming && (
        <p className="shrink-0 border-b border-border px-4 py-1 text-[11px] text-yellow-500" data-testid="breakout-warmup">
          прогрев: {warmup.ready} из {warmup.total} монет готовы, остальные без сигналов пробоя
        </p>
      )}
      <div className={`${BREAKOUT_COLUMNS} h-7 shrink-0 border-b border-border text-[11px] text-muted-foreground`} role="row">
        <span>Символ</span>
        <span>Статус</span>
        <span className="text-right">{side === "long" ? "Уровень H" : "Уровень L"}</span>
        <span className="text-right" title="Расстояние от уровня в сторону пробоя: % и ATR; минус — уровень ещё не пройден">До уровня</span>
        <span className="text-right" title="Объём текущей 15m-свечи (прогноз к закрытию) к среднему за 20 свечей">RVOL</span>
        <span className="text-right" title="Изменение открытого интереса на Bybit за 45 минут (3 свечи 15m)">ΔOI 45м</span>
        <span className="text-right" title="Сила пробоя 0–100">Сила</span>
        <span className="text-right" title={`${SR_TITLE}. Вкладка отсортирована по SR`}>SR ▾</span>
        <span className="text-right">Время</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" role="table" aria-label={side === "long" ? "Пробой ЛОНГ" : "Пробой ШОРТ"}>
        {own.map(rowOf)}
        {packs.map(({ t, rows: pack }) => {
          const open = opened.has(t);
          return (
            <Fragment key={t}>
              <button
                type="button" aria-expanded={open} data-testid="breakout-pack" onClick={() => toggle(t)}
                className="flex h-8 w-full items-center gap-2 border-y border-border px-4 text-left text-xs text-muted-foreground hover:bg-muted/60"
                title="Монеты вышли из диапазона вместе, одной 15m-свечой: это один ход рынка, а не столько сигналов. На истории 24–31 декабря 2026 такие пробои за 4 часа не дали ничего сверх рынка: +0,03 ± 0,35%"
              >
                <span>{open ? "▾" : "▸"}</span>
                <span>Ход рынка в {shortTime(t)}: {coinsText(pack.length)} вместе</span>
                {!open && <span className="truncate">{pack.map((row) => tickerOf(row.symbol)).join(", ")}</span>}
              </button>
              {open && pack.map(rowOf)}
            </Fragment>
          );
        })}
        {rows.length === 0 && (
          <p className="p-4 text-xs text-muted-foreground" data-testid="breakout-empty">
            Сейчас нет монет у уровня или в пробое {side === "long" ? "вверх" : "вниз"}
          </p>
        )}
      </div>
    </>
  );
}
