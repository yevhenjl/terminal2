"use client";

import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { DEFAULTS } from "@/config/defaults";
import { tickerOf } from "@/lib/assets/search";
import { formatPct, formatTurnover, visibleSymbols, type SortDir, type SortKey } from "@/lib/assets/view";
import { useAssetFeed } from "@/lib/assets/use-asset-feed";
import type { TickerRow } from "@/lib/screener/events";

const ROW_HEIGHT = DEFAULTS.assets.rowHeightPx;
const USDT_PER_MILLION = 1e6;
const COLUMNS = "grid grid-cols-[68px_minmax(0,1fr)_56px_56px_44px] items-center gap-1 px-3";

// One entry per grid column; the price column has no sort (PRD §9 lists ticker, 5m %, 24h % and turnover)
const HEADERS: { key: SortKey | null; label: string; align: string }[] = [
  { key: "ticker", label: "Тикер", align: "text-left" },
  { key: null, label: "Цена", align: "text-right" },
  { key: "change5m", label: "5м", align: "text-right" },
  { key: "change24h", label: "24ч", align: "text-right" },
  { key: "turnover", label: "Оборот", align: "text-right" },
];

const SORT_ARIA = { asc: "ascending", desc: "descending" } as const;
const SORT_ARROW = { asc: " ▲", desc: " ▼" } as const;

const pctColor = (pct: number | null) =>
  pct === null || pct === 0 ? "text-muted-foreground" : pct > 0 ? "text-emerald-400" : "text-red-400";

const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

interface AssetRowProps {
  row: TickerRow;
  precision: number | undefined;
  active: boolean;
  top: number;
  onSelect: (symbol: string) => void;
}

// Memoised: the list re-renders every second, but only rows whose data changed get a new `row` object
const AssetRow = memo(function AssetRow({ row, precision, active, top, onSelect }: AssetRowProps) {
  // Highlight the price cell for 300 ms when the price moves: a new key restarts the CSS animation,
  // so no timers are needed (state is adjusted during render, React's pattern for "derived from a change")
  const [seen, setSeen] = useState({ last: row.last, n: 0, dir: 0 });
  if (seen.last !== row.last) setSeen({ last: row.last, n: seen.n + 1, dir: row.last > seen.last ? 1 : -1 });

  const style: CSSProperties = { height: ROW_HEIGHT, transform: `translateY(${top}px)` };
  return (
    <div
      role="button"
      tabIndex={-1}
      data-testid="asset-row"
      data-symbol={row.symbol}
      aria-current={active ? "true" : undefined}
      onClick={() => onSelect(row.symbol)}
      style={style}
      className={`${COLUMNS} absolute top-0 left-0 w-full cursor-pointer text-xs hover:bg-muted/60 ${active ? "bg-accent" : ""}`}
    >
      <span className="truncate font-medium">{tickerOf(row.symbol)}</span>
      <span
        key={seen.n}
        className={`rounded-sm px-1 text-right font-mono tabular-nums ${seen.dir > 0 ? "flash-up" : seen.dir < 0 ? "flash-down" : ""}`}
        style={{ animationDuration: `${DEFAULTS.assets.flashMs}ms` }}
        data-testid="asset-price"
      >
        {precision === undefined ? row.last : row.last.toFixed(precision)}
      </span>
      <span className={`text-right font-mono tabular-nums ${pctColor(row.change5mPct)}`}>{formatPct(row.change5mPct)}</span>
      <span className={`text-right font-mono tabular-nums ${pctColor(row.change24hPct)}`}>{formatPct(row.change24hPct)}</span>
      <span className="text-right font-mono text-muted-foreground tabular-nums">{formatTurnover(row.quoteVolume24h)}</span>
    </div>
  );
});

export interface AssetListProps {
  activeSymbol: string;
  onSelect: (symbol: string) => void;
}

/** Right column (PRD §9): live, virtualised list with search, sorting and a liquidity filter. */
export function AssetList({ activeSymbol, onSelect }: AssetListProps) {
  const { rows, connected, precision, loadError } = useAssetFeed();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: "turnover", dir: "desc" });
  const [minVolM, setMinVolM] = useState(String(DEFAULTS.assets.minQuoteVol24h / USDT_PER_MILLION));
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const minQuoteVol = Number.isFinite(Number(minVolM)) ? Math.max(0, Number(minVolM)) * USDT_PER_MILLION : 0;
  const symbols = useMemo(
    () => visibleSymbols(rows, { sort: sort.key, dir: sort.dir, minQuoteVol, query }),
    [rows, sort, minQuoteVol, query],
  );
  const bySymbol = useMemo(() => new Map(rows.map((r) => [r.symbol, r])), [rows]);

  // TanStack Virtual returns unmemoizable functions; the React Compiler lint only notes that it skips this component
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: symbols.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => symbols[index],
    overscan: DEFAULTS.assets.overscanRows,
  });

  // `/` jumps to the search; ↑ / ↓ walk the visible list (PRD §9)
  const keyState = useRef({ symbols, activeSymbol, onSelect, scrollTo: virtualizer.scrollToIndex });
  useEffect(() => {
    keyState.current = { symbols, activeSymbol, onSelect, scrollTo: virtualizer.scrollToIndex };
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "/" && !isEditable(event.target)) {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      // Other inputs (the turnover filter) keep their own arrow keys; the search box does not need them
      if (isEditable(event.target) && event.target !== searchRef.current) return;
      const { symbols, activeSymbol, onSelect, scrollTo } = keyState.current;
      if (symbols.length === 0) return;
      event.preventDefault();
      const at = symbols.indexOf(activeSymbol);
      const next = at === -1 ? (event.key === "ArrowDown" ? 0 : symbols.length - 1) : Math.min(symbols.length - 1, Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1)));
      if (symbols[next] === activeSymbol) return;
      onSelect(symbols[next]);
      scrollTo(next);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const toggleSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "ticker" ? "asc" : "desc" }));

  return (
    <div className="flex h-full min-h-0 flex-col text-sm">
      <div className="flex items-center gap-2 border-b border-border p-2">
        <input
          ref={searchRef}
          type="search"
          role="searchbox"
          aria-label="Поиск"
          placeholder="Поиск ( / )"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && symbols[0]) {
              onSelect(symbols[0]);
              searchRef.current?.blur();
            } else if (e.key === "Escape") {
              setQuery("");
              searchRef.current?.blur();
            }
          }}
          className="h-7 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring"
        />
        <label className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title="Скрыть активы с оборотом за 24ч меньше, млн USDT">
          ≥
          <input
            type="number"
            min={0}
            step={1}
            aria-label="Минимальный оборот, млн USDT"
            value={minVolM}
            onChange={(e) => setMinVolM(e.target.value)}
            className="h-7 w-12 rounded-md border border-input bg-transparent px-1 text-right text-xs outline-none focus-visible:border-ring"
          />
          M
        </label>
      </div>

      <div className={`${COLUMNS} h-7 shrink-0 border-b border-border text-[11px] text-muted-foreground`} role="row">
        {HEADERS.map(({ key, label, align }) =>
          key === null ? (
            <span key={label} className={align}>{label}</span>
          ) : (
            <span key={key} role="columnheader" aria-sort={sort.key === key ? SORT_ARIA[sort.dir] : "none"} className={align}>
              <button type="button" onClick={() => toggleSort(key)} className="hover:text-foreground">
                {label}
                {sort.key === key ? SORT_ARROW[sort.dir] : ""}
              </button>
            </span>
          ),
        )}
      </div>

      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto" data-testid="asset-scroll">
        <div style={{ height: virtualizer.getTotalSize() }} className="relative w-full">
          {virtualizer.getVirtualItems().map((item) => {
            const row = bySymbol.get(symbols[item.index]);
            return row ? (
              <AssetRow key={row.symbol} row={row} precision={precision[row.symbol]} active={row.symbol === activeSymbol} top={item.start} onSelect={onSelect} />
            ) : null;
          })}
        </div>
        {symbols.length === 0 && (
          <p className="p-3 text-xs text-muted-foreground" data-testid="asset-empty">
            {loadError && rows.length === 0 ? "Не удалось загрузить список" : rows.length === 0 ? "Загрузка…" : "Ничего не найдено"}
          </p>
        )}
      </div>

      {!connected && rows.length > 0 && (
        <p className="border-t border-border px-3 py-1 text-[11px] text-yellow-500" data-testid="asset-offline">
          Нет связи с сервером, цены устарели
        </p>
      )}
    </div>
  );
}
