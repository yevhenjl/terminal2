"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { TradeCheck } from "@/components/reversal/trade-check";
import { DEFAULTS } from "@/config/defaults";
import { tickerOf } from "@/lib/assets/search";
import { formatUsdt } from "@/lib/book/bins";
import { passWheel } from "@/lib/chart/pass-wheel";
import { plainPrice } from "@/lib/chart/price-format";
import { useNow } from "@/lib/chart/use-now";
import { useBookWalls } from "@/lib/reversal/book-walls";
import type { EndedPlan, ReversalRow } from "@/lib/reversal/events";
import { COMPONENT_LABEL, historyText, outcomeText, reversalTone, tradeWord, verdict } from "@/lib/reversal/labels";
import { costShare, paysOff } from "@/lib/reversal/plan";
import { breakEvenPrice, limitEntry, minLeverage, planLines, wallsBeyond, type ChartPlan, type PlanEdits } from "@/lib/reversal/plan-lines";
import { useServerStream } from "@/lib/stream/use-server-stream";
import type { ReversalComponents, ReversalPlan } from "@/lib/types";

const CFG = DEFAULTS.reversal;
/** EventSource reconnects by itself within a second or so: only a longer silence is worth a warning. */
const OFFLINE_MS = 3000;

const COMPONENTS = Object.keys(COMPONENT_LABEL) as (keyof ReversalComponents)[];

const clock = (t: number) => new Date(t).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", hour12: false });
const share = (bps: number) => `${Number((bps / 100).toFixed(3))}%`;
const quantity = (x: number) => (x >= 1000 ? Math.round(x).toLocaleString("ru-RU") : plainPrice(Number(x.toPrecision(3))));
const ratios = (plan: ReversalPlan) => plan.rrNet.slice(0, planLines(plan).length - 1).map((r) => r.toFixed(2)).join(" / ");

const toggleTitle = (show: boolean) => `Клик или X — ${show ? "скрыть" : "показать"} план разворота`;

export interface ReversalPanelProps {
  /** The Reversal Setup of the chart's symbol as the server sent it, or null. */
  row: ReversalRow | null;
  /** The symbol's plan that ended in the last minutes, or null. */
  ended: EndedPlan | null;
  /** The plan and its card are shown (key `X`). */
  show: boolean;
  /** The manual calculator's plan stands on the chart in place of this one: no card, the verdict stays. */
  replaced?: boolean;
  onToggle: () => void;
  edits: PlanEdits;
  /** Setting `depositUsdt`; 0 = not set. */
  depositUsdt: number;
  /** Weights of E that the server works with. */
  weights?: ReversalComponents;
  /** Exchange clock minus ours, ms. */
  clockOffsetMs: number;
}

/**
 * The verdict on a strong move (PRD §4 «Плашка разворота», §10.7), above the hint cards: the state and E as the server sent
 * them (ADR-0002), and under it the card of the plan. Only the badge and the buttons take the pointer.
 */
export function ReversalPanel({ row, ended, show, replaced = false, onToggle, edits, depositUsdt, weights = CFG.weights, clockOffsetMs }: ReversalPanelProps) {
  const offline = useOffline();
  if (!row && !ended) return null;
  return (
    <>
      {row && <Badge row={row} show={show} onToggle={onToggle} />}
      {ended && (
        <button
          type="button" onClick={onToggle} onWheel={passWheel} aria-pressed={show} data-testid="reversal-ended" data-outcome={ended.outcome}
          title={toggleTitle(show)}
          className="pointer-events-auto w-full rounded-md border border-border bg-background/85 px-2.5 py-1.5 text-left text-xs leading-4 shadow"
        >
          <span className="font-semibold">План {tradeWord(ended.plan.side)}а завершён в {clock(ended.ts)}:</span>{" "}
          <span className="text-muted-foreground">{outcomeText(ended, plainPrice)}</span>
        </button>
      )}
      {offline && (
        <p className="rounded-md border border-yellow-500 bg-background/85 px-2.5 py-1 text-xs text-yellow-500" data-testid="reversal-offline">
          Нет связи с сервером: состояние могло измениться
        </p>
      )}
      {show && !replaced && row && (row.state === "exhaustion" || row.state === "trigger") && (
        <PlanCard row={row} edits={edits} depositUsdt={depositUsdt} weights={weights} clockOffsetMs={clockOffsetMs} />
      )}
    </>
  );
}

function Badge({ row, show, onToggle }: Pick<ReversalPanelProps, "show" | "onToggle"> & { row: ReversalRow }) {
  const { title, what } = verdict(row, plainPrice);
  return (
    <button
      type="button" onClick={onToggle} onWheel={passWheel} aria-pressed={show} data-testid="reversal-badge" data-state={row.state}
      title={`${row.reasons.join(", ")}${row.reasons.length > 0 ? ". " : ""}${toggleTitle(show)}`}
      className="pointer-events-auto flex w-full items-baseline gap-2 rounded-md border border-border bg-background/85 px-2.5 py-1.5 text-left text-xs leading-4 shadow"
    >
      <span className={`shrink-0 font-semibold ${reversalTone(row)}`}>{title}</span>
      <span className="shrink-0 font-mono" data-testid="reversal-e">E {Math.round(row.e)}</span>
      <span className="text-muted-foreground">{what}</span>
      {!show && <kbd className="ml-auto shrink-0 text-muted-foreground">X</kbd>}
    </button>
  );
}

function PlanCard({ row, edits, depositUsdt, weights, clockOffsetMs }: Pick<ReversalPanelProps, "edits" | "depositUsdt" | "clockOffsetMs"> & { row: ReversalRow; weights: ReversalComponents }) {
  const levels = useSyncExternalStore(edits.subscribe, () => edits.get(row.id), () => null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `levels` is what `apply` reads from the store
  const plan = useMemo(() => (row.state === "trigger" ? edits.apply(row) : null), [row, edits, levels]);
  return (
    <section
      className="flex flex-col gap-1.5 rounded-md border border-border bg-background/85 px-2.5 py-2 text-[11px] leading-4 shadow"
      aria-label="План разворота" data-testid="reversal-card"
    >
      {plan && (
        <PlanNumbers
          plan={plan} row={row} depositUsdt={depositUsdt} clockOffsetMs={clockOffsetMs}
          onReset={levels ? () => edits.set(row.id, null) : null}
        />
      )}
      <Exhaustion row={row} weights={weights} />
      <Walls row={row} />
      <History row={row} />
    </section>
  );
}

/** The numbers of a plan as it is drawn: of a Trigger, or of the manual calculator. `plan`: with the trader's own levels; the server judges the one in `row`. */
export function PlanNumbers({ plan, row: { symbol, level, tp1At, plan: own }, depositUsdt, clockOffsetMs, onReset, recorded }: {
  plan: ReversalPlan; row: ChartPlan; depositUsdt: number; clockOffsetMs: number; onReset: (() => void) | null; recorded?: boolean;
}) {
  const now = useNow() + clockOffsetMs;
  const limit = tp1At === null ? limitEntry(plan, level) : null;
  const leverage = minLeverage(plan, depositUsdt);
  const { feeBps, spreadBps, slippageBps } = plan.costs;
  const [half, second, rest] = CFG.exitSplit;
  // a TP1 nearer than the costs is reached before the price is past the break-even
  const stopAfter = plan.rrNet[0] > 0 ? "" : ", когда цена его пройдёт";
  const even = plainPrice(breakEvenPrice(plan));
  const after = (bars: number) => clock(plan.entryT + bars * 300_000);
  return (
    <>
      {tp1At !== null && (
        <p className="font-semibold text-emerald-400" data-testid="plan-tp1">
          TP1 {plainPrice((own ?? plan).tp[0])} взят в {clock(tp1At)}: закрыть {half}%, стоп в {even}
        </p>
      )}
      {(plan.wideStop || !paysOff(plan)) && (
        <p className="font-semibold text-yellow-400" data-testid="plan-warning">
          {[plan.wideStop && "стоп слишком широкий", !paysOff(plan) && "не окупает издержки"].filter(Boolean).join(" · ")}
        </p>
      )}
      <dl className="grid grid-cols-[64px_minmax(0,1fr)] gap-x-2 tabular-nums">
        <Line name="Вход" testId="plan-entry">{plainPrice(plan.entry)} · {tp1At === null ? "SL" : "начальный SL"} {plainPrice(plan.sl)}</Line>
        <Line name="R:R" testId="plan-rr">{ratios(plan)}</Line>
        <Line name="Размер" testId="plan-size">
          {quantity(plan.sizeQty)} {tickerOf(symbol)} · {Math.round(plan.sizeUsdt).toLocaleString("ru-RU")} USDT · риск {plan.riskUsdt} USDT
        </Line>
        <Line name="Плечо" testId="plan-leverage">{leverage === null ? "задайте депозит в настройках" : `от ×${leverage}`}</Line>
        <Line name="Издержки" testId="plan-costs">
          {share(costShare(plan.costs) * 10_000)}: комиссии {share(feeBps)}, спред {spreadBps === null ? "нет данных" : share(spreadBps)}, проскальз. {share(slippageBps)}
        </Line>
        {limit && now < limit.until && (
          <Line name="Лимитом" testId="plan-limit">{plainPrice(limit.plan.entry)} до {clock(limit.until)} · R:R {ratios(limit.plan)}</Line>
        )}
        <Line name="Выход" testId="plan-exit">
          {plan.exit === "single"
            ? `весь объём на TP; без TP и SL к ${after(plan.timeStopBars)} — закрыть`
            : tp1At === null
            ? `${half}% на TP1 и стоп в ${even}${stopAfter}, ${second}% на TP2, ${rest}% на TP3; без TP1 к ${after(plan.timeStopBars)} — закрыть`
            : `${second}% на TP2, ${rest}% на TP3; что осталось к ${after(CFG.maxPlanBars)} — закрыть`}
        </Line>
      </dl>
      {/* once TP1 is taken the entry is past: nothing to check */}
      {tp1At === null && <TradeCheck plan={plan} symbol={symbol} depositUsdt={depositUsdt} recorded={recorded} />}
      {onReset && (
        <button
          type="button" onClick={onReset} onWheel={passWheel} data-testid="plan-reset"
          className="pointer-events-auto self-start rounded border border-border px-1.5 text-muted-foreground hover:text-foreground"
        >
          Вернуть SL и TP по плану
        </button>
      )}
    </>
  );
}

function Line({ name, testId, children }: { name: string; testId: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{name}</dt>
      <dd data-testid={testId}>{children}</dd>
    </>
  );
}

/** E by its components, each as the server scored it: 0 to the full weight, or «нет данных». */
function Exhaustion({ row, weights }: { row: ReversalRow; weights: ReversalComponents }) {
  return (
    <ul className="grid grid-cols-2 gap-x-3" data-testid="reversal-components" aria-label="Из чего сложилась оценка истощения">
      {COMPONENTS.map((key) => {
        const value = row.components[key];
        return (
          <li key={key} className="flex items-center gap-1.5" data-component={key} title={`${COMPONENT_LABEL[key]}: вес ${weights[key]}`}>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{COMPONENT_LABEL[key]}</span>
            {value === undefined ? <span className="text-muted-foreground/70">нет данных</span> : (
              <>
                <span className="h-1 w-10 shrink-0 overflow-hidden rounded bg-muted" aria-hidden>
                  <span className="block h-full bg-yellow-400" style={{ width: `${value * 100}%` }} />
                </span>
                <span className="w-8 shrink-0 text-right font-mono tabular-nums">{Math.round(value * 100)}%</span>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** What the backtest gave for such plans on this side (PRD §10.7). */
function History({ row }: { row: ReversalRow }) {
  const { text, verdict: judged, tone } = historyText(row);
  return (
    <p className="text-muted-foreground" data-testid="reversal-history" title="Последний бэктест разворотов с вашими комиссией и весами и обычным проскальзыванием: вход по рынку, весь выход на TP1. R здесь это риск плана вместе с издержками, стоп равен −1R">
      {text}<span className={tone}>{judged}</span>
    </p>
  );
}

/** Walls past the top (or the bottom): context without a weight, only while the order book is shown (ADR-0002). */
function Walls({ row }: { row: ReversalRow }) {
  const book = useBookWalls();
  if (book?.symbol !== row.symbol) return null;
  const walls = wallsBeyond(book.walls, row.side, row.b);
  return (
    <p className="text-muted-foreground" data-testid="reversal-walls">
      Плотности {row.side === "short" ? "над вершиной" : "под дном"}: {walls.length === 0 ? "нет" : walls.map((w) => `${formatUsdt(w.usdt)} у ${plainPrice(w.price)}`).join(", ")}
    </p>
  );
}

/** True once `/api/stream` has been away for a few seconds: a cancelled plan would still stand on the chart. */
function useOffline(): boolean {
  const { assets } = useServerStream();
  const connected = useSyncExternalStore(assets.subscribe, assets.getConnected, assets.getConnected);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (connected) return;
    const timer = setTimeout(() => setOffline(true), OFFLINE_MS);
    return () => {
      clearTimeout(timer);
      setOffline(false);
    };
  }, [connected]);
  return offline;
}
