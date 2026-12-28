"use client";

import { useCallback, useEffect, useState } from "react";
import { DEFAULTS } from "@/config/defaults";
import { formatUsdt } from "@/lib/book/bins";
import { plainPrice } from "@/lib/chart/price-format";
import { signedR } from "@/lib/reversal/labels";
import { riskText, totalRisk } from "@/lib/trades/open-risk";
import { fetchTrades, removeTrade } from "@/lib/trades/client";
import { resultOf, type ExitReason, type JournalTrade, type Mean, type TradesResponse, type TradeSummary } from "@/lib/trades/trade";

const RELOAD_MS = 10_000;
const NEEDED = DEFAULTS.backtest.minEvents;
const EXIT: Record<ExitReason, string> = { tp: "тейк", sl: "стоп", be: "безубыток", time: "по времени" };
const CELL = "px-2 py-1 whitespace-nowrap tabular-nums";

const when = (t: number) => new Date(t).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const withError = ({ mean, error }: Mean) => `${signedR(mean)}${error === null ? "" : ` ± ${error.toFixed(2).replace(".", ",")}`} R`;
const RISK_TONE = { ok: "", warn: "text-yellow-400", bad: "font-semibold text-red-400" };
const toneOf = (x: number) => (x > 0 ? "text-emerald-400" : x < 0 ? "text-red-400" : "");

/** `/journal`: the recorded plans of the calculator, and whether they did better than the same trade on other coins. */
export function JournalPage() {
  const [data, setData] = useState<TradesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await fetchTrades(signal);
      setData(next);
      setError(null);
    } catch (e) {
      if (!signal?.aborted) setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    const reload = () => void load(abort.signal);
    const first = setTimeout(reload, 0);
    const timer = setInterval(reload, RELOAD_MS);
    return () => { clearTimeout(first); clearInterval(timer); abort.abort(); };
  }, [load]);
  const remove = (id: string) => void removeTrade(id).then(() => load(), (e: unknown) => setError(e instanceof Error ? e.message : String(e)));

  return (
    <div className="flex h-screen flex-col">
      <header className="flex h-12 shrink-0 items-center gap-4 border-b border-border px-4">
        {/* a page load, as on the way here: the terminal starts with fresh data */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/" className="text-sm text-muted-foreground hover:text-foreground">← Терминал</a>
        <h1 className="text-sm font-semibold">Журнал</h1>
      </header>
      <main className="min-h-0 flex-1 overflow-auto p-4 text-xs">
        {error && <p role="alert" className="mb-3 text-yellow-500">Журнал не загружен: {error}. Пробую ещё раз…</p>}
        {data && data.open.length > 0 && <OpenRisk {...data} />}
        {data && <Summary summary={data.summary} />}
        {data?.trades.length === 0 && (
          <p className="text-muted-foreground" data-testid="journal-empty">
            Записей нет. На графике: Shift+клик ставит вход, следующий клик стоп, в карточке калькулятора кнопка «Записать».
          </p>
        )}
        {data && data.trades.length > 0 && (
          <table className="text-left">
            <thead className="text-muted-foreground">
              <tr className="border-b border-border">
                {["Записано", "Монета", "", "Вход", "SL", "TP", "Итог", "R после издержек", "R до издержек", "Другие монеты", "Стакан при записи", ""].map((h, i) => <th key={i} className={`${CELL} font-normal`}>{h}</th>)}
              </tr>
            </thead>
            <tbody>{data.trades.map((t) => <Row key={t.id} trade={t} onRemove={() => remove(t.id)} />)}</tbody>
          </table>
        )}
      </main>
    </div>
  );
}

/** What is lost if every stop is hit at once: they often are, coins go together. */
function OpenRisk({ open, depositUsdt }: Pick<TradesResponse, "open" | "depositUsdt">) {
  const risk = totalRisk(open, depositUsdt);
  return (
    <p className={`mb-2 ${RISK_TONE[risk.level]}`} data-testid="journal-risk" data-level={risk.level} title="Планы, которые идут или ждут лимит. После TP1 план не считается: стоп в безубытке">
      Все стопы сразу: {riskText(risk)}
    </p>
  );
}

function Summary({ summary: { n, net, open, missed, compared, edge, enough } }: { summary: TradeSummary }) {
  if (n + open + missed === 0) return null;
  return (
    <section className="mb-4 flex max-w-4xl flex-col gap-1" data-testid="journal-summary" aria-label="Итог журнала">
      <p>
        Закрыто {n}{enough ? "" : ` из ${NEEDED} нужных: сделок мало, вывода нет`} · открыто {open} · лимит не исполнен {missed}
      </p>
      {net && <p>Средний результат после издержек: <span className="font-mono">{withError(net)}</span></p>}
      {edge && (
        <p>
          Лучше такой же сделки на других монетах, до издержек: <span className="font-mono">{withError(edge)}</span> (сравнено {compared})
          {enough && <>: <span className="font-semibold" data-testid="journal-verdict">{verdictOf(edge)}</span></>}
        </p>
      )}
      <p className="text-muted-foreground">± это две ошибки. Перевес 0,2R виден примерно с 350 сделок. Ордера не отправляются, проскальзывание взято из издержек плана.</p>
    </section>
  );
}

function verdictOf({ mean, error }: Mean): string {
  if (error === null || Math.abs(mean) <= error) return "разницы с другими монетами больше ошибки нет";
  return `ваши входы ${mean > 0 ? "лучше" : "хуже"} тех же сделок на других монетах`;
}

function Row({ trade, onRemove }: { trade: JournalTrade; onRemove: () => void }) {
  const [asked, setAsked] = useState(false);
  const { symbol, side, entry, sl, tp, exit, createdTs, control, context: { book } } = trade;
  const result = resultOf(trade);
  const wall = book?.walls.find((w) => w.confirmed);
  return (
    <tr className="border-b border-border/50" data-testid="journal-row">
      <td className={CELL}>{when(createdTs)}</td>
      <td className={CELL}>{symbol}</td>
      <td className={`${CELL} ${side === "long" ? "text-[#26a69a]" : "text-[#ef5350]"}`}>{side === "long" ? "лонг" : "шорт"}</td>
      <td className={CELL}>{plainPrice(entry)}</td>
      <td className={CELL}>{plainPrice(sl)}</td>
      <td className={CELL}>{(exit === "single" ? tp.slice(0, 1) : tp).map(plainPrice).join(" / ")}</td>
      <td className={CELL} title={trade.uncertain && "Решила минута самой записи или взятия TP1: в её свече есть и более ранние цены"}>{outcomeOf(trade)}{trade.uncertain && " ≈"}</td>
      <td className={`${CELL} font-mono ${toneOf(result?.net ?? 0)}`}>{result ? signedR(result.net) : "—"}</td>
      <td className={`${CELL} font-mono`}>{result ? signedR(result.gross) : "—"}</td>
      <td className={`${CELL} font-mono`} title={control ? `Монет: ${control.n}` : undefined}>{control && control.gross !== null ? signedR(control.gross) : "—"}</td>
      <td className={`${CELL} text-muted-foreground`}>
        {book ? `спред ${book.spreadBps === null ? "?" : (book.spreadBps / 100).toFixed(3)}%${wall ? ` · плотность ${formatUsdt(wall.usdt)} в ${wall.distPct.toFixed(1)}% ${wall.side === "bid" ? "снизу" : "сверху"}` : ""}` : "нет"}
      </td>
      <td className={CELL}>
        <button type="button" onClick={() => (asked ? onRemove() : setAsked(true))} onBlur={() => setAsked(false)} className="text-muted-foreground hover:text-foreground">
          {asked ? "Точно удалить" : "Удалить"}
        </button>
      </td>
    </tr>
  );
}

function outcomeOf({ state, exits }: JournalTrade): string {
  if (state === "waiting") return "ждёт лимит";
  if (state === "missed") return "лимит не исполнен";
  const how = exits.map(({ share, why }) => (share === 1 ? EXIT[why] : `${Math.round(share * 100)}% ${EXIT[why]}`)).join(", ");
  return state === "open" ? ["идёт", how].filter(Boolean).join(": ") : how;
}
