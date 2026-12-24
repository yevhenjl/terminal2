"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { DEFAULTS } from "@/config/defaults";
import { tickerOf } from "@/lib/assets/search";
import { exportFavorites, moveFavorite, parseFavoritesImport, toggleFavorite } from "@/lib/assets/favorites";
import { formatPct, formatTurnover, visibleFavorites, visibleSymbols, type SortDir, type SortKey } from "@/lib/assets/view";
import { useAssetFeed } from "@/lib/assets/use-asset-feed";
import type { TickerRow } from "@/lib/screener/events";
import { readAssetTab, writeAssetTab, type AssetTab } from "@/lib/view-state";

const ROW_HEIGHT = DEFAULTS.assets.rowHeightPx;
const USDT_PER_MILLION = 1e6;
// The ticker column also holds the ★ (PRD §9 row: ★ · ticker · price · 5m % · 24h % · turnover)
const COLUMNS = "grid grid-cols-[76px_minmax(0,1fr)_52px_54px_40px] items-center gap-1 px-3";
/** The right column without its border: a scrollbar that takes room lies over the right padding of the rows, not on the prices. */
const LIST_WIDTH = "w-[calc(20rem-1px)]";
/** A price with more characters (1000PEPE: 0.0123456) gets a smaller font, or it would run into the 5m column. */
const PRICE_CHARS = 7;
const DRAG_TYPE = "application/x-scalp-symbol";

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

type DropMark = "before" | "after" | null;

interface AssetRowProps {
  row: TickerRow;
  precision: number | undefined;
  active: boolean;
  favorite: boolean;
  /** The symbol's mark in «Рекомендуемые» (⚡ Impulse), or undefined. */
  badge: string | undefined;
  /** Rows of the «Избранное» tab can be dragged to reorder the list. */
  draggable: boolean;
  /** Where the dragged favorite would land relative to this row, or null. */
  dropMark: DropMark;
  top: number;
  onSelect: (symbol: string) => void;
  onToggleFavorite: (symbol: string) => void;
  onDragStart: (symbol: string, event: DragEvent) => void;
  onDragOver: (symbol: string, event: DragEvent) => void;
  onDrop: (symbol: string, event: DragEvent) => void;
  onDragEnd: () => void;
}

// Memoised: the list re-renders every second, but only rows whose data changed get a new `row` object
const AssetRow = memo(function AssetRow({
  row, precision, active, favorite, badge, draggable, dropMark, top, onSelect, onToggleFavorite, onDragStart, onDragOver, onDrop, onDragEnd,
}: AssetRowProps) {
  // Highlight the price cell for 300 ms when the price moves: a new key restarts the CSS animation,
  // so no timers are needed (state is adjusted during render, React's pattern for "derived from a change")
  const [seen, setSeen] = useState({ last: row.last, n: 0, dir: 0 });
  if (seen.last !== row.last) setSeen({ last: row.last, n: seen.n + 1, dir: row.last > seen.last ? 1 : -1 });

  const price = precision === undefined ? String(row.last) : row.last.toFixed(precision);
  const style: CSSProperties = { height: ROW_HEIGHT, transform: `translateY(${top}px)` };
  return (
    <div
      role="button"
      tabIndex={-1}
      data-testid="asset-row"
      data-symbol={row.symbol}
      data-favorite={favorite ? "true" : undefined}
      data-drop={dropMark ?? undefined}
      aria-current={active ? "true" : undefined}
      onClick={() => onSelect(row.symbol)}
      draggable={draggable}
      onDragStart={draggable ? (e) => onDragStart(row.symbol, e) : undefined}
      onDragOver={draggable ? (e) => onDragOver(row.symbol, e) : undefined}
      onDrop={draggable ? (e) => onDrop(row.symbol, e) : undefined}
      onDragEnd={draggable ? onDragEnd : undefined}
      style={style}
      className={`${COLUMNS} absolute top-0 left-0 w-full cursor-pointer text-xs hover:bg-muted/60 ${active ? "bg-accent" : ""} ${
        dropMark === "before" ? "shadow-[inset_0_2px_0_var(--color-ring)]" : dropMark === "after" ? "shadow-[inset_0_-2px_0_var(--color-ring)]" : ""
      }`}
    >
      <span className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          tabIndex={-1}
          aria-label={favorite ? `Убрать ${tickerOf(row.symbol)} из избранного` : `Добавить ${tickerOf(row.symbol)} в избранное`}
          aria-pressed={favorite}
          data-testid="favorite-star"
          onClick={(e) => {
            e.stopPropagation(); // the star does not open the symbol
            onToggleFavorite(row.symbol);
          }}
          className={`shrink-0 leading-none ${favorite ? "text-yellow-400" : "text-muted-foreground/40 hover:text-muted-foreground"}`}
        >
          {favorite ? "★" : "☆"}
        </button>
        <span className="truncate font-medium">{tickerOf(row.symbol)}</span>
        {badge && (
          <span className="shrink-0 text-[10px] leading-none text-yellow-400" data-testid="asset-badge" title="Есть в «Рекомендуемых»">
            {badge}
          </span>
        )}
      </span>
      <span
        key={seen.n}
        className={`rounded-sm px-0.5 text-right font-mono tabular-nums ${price.length > PRICE_CHARS ? "text-[10px] leading-4" : ""} ${seen.dir > 0 ? "flash-up" : seen.dir < 0 ? "flash-down" : ""}`}
        style={{ animationDuration: `${DEFAULTS.assets.flashMs}ms` }}
        data-testid="asset-price"
      >
        {price}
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
  /** Ordered favorites from the server settings (PRD §9). */
  favorites: readonly string[];
  onFavoritesChange: (favorites: string[]) => void;
  /** Marks of symbols that are in «Рекомендуемые» (PRD §9: ▲ long, ▼ short, ⚡ Impulse). */
  badges?: ReadonlyMap<string, string>;
}

const NO_BADGES: ReadonlyMap<string, string> = new Map();

/** Right column (PRD §9): live, virtualised list with search, sorting, a liquidity filter and favorites. */
export function AssetList({ activeSymbol, onSelect, favorites, onFavoritesChange, badges = NO_BADGES }: AssetListProps) {
  const { rows, connected, lateSec, precision, loadError } = useAssetFeed();
  const [tab, setTab] = useState<AssetTab>(readAssetTab); // view state: the tab the trader left on
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: "turnover", dir: "desc" });
  const [minVolM, setMinVolM] = useState(String(DEFAULTS.assets.minQuoteVol24h / USDT_PER_MILLION));
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const minQuoteVol = Number.isFinite(Number(minVolM)) ? Math.max(0, Number(minVolM)) * USDT_PER_MILLION : 0;
  const symbols = useMemo(
    () => (tab === "favorites" ? visibleFavorites(rows, favorites, query) : visibleSymbols(rows, { sort: sort.key, dir: sort.dir, minQuoteVol, query })),
    [tab, rows, favorites, sort, minQuoteVol, query],
  );
  const bySymbol = useMemo(() => new Map(rows.map((r) => [r.symbol, r])), [rows]);
  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);

  const pickTab = (next: AssetTab) => {
    setTab(next);
    writeAssetTab(next);
  };

  // The row callbacks read the latest list through a ref, so they stay stable and the memoised rows
  // do not all re-render when the favorites change
  const favState = useRef({ favorites, onFavoritesChange });
  useEffect(() => {
    favState.current = { favorites, onFavoritesChange };
  });
  const toggle = useCallback((symbol: string) => {
    const { favorites, onFavoritesChange } = favState.current;
    const next = toggleFavorite(favorites, symbol);
    favState.current = { favorites: next, onFavoritesChange }; // a second toggle before the re-render sees this one
    onFavoritesChange(next);
  }, []);

  // Drag to reorder (PRD §9): only in the «Избранное» tab, where the list is the trader's own order
  const [drag, setDrag] = useState<{ symbol: string; over: string | null; mark: DropMark } | null>(null);
  const dragRef = useRef(drag);
  useEffect(() => {
    dragRef.current = drag;
  });
  const onDragStart = useCallback((symbol: string, event: DragEvent) => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(DRAG_TYPE, symbol);
    event.dataTransfer.setData("text/plain", symbol);
    setDrag({ symbol, over: null, mark: null });
  }, []);
  const onDragOver = useCallback((symbol: string, event: DragEvent) => {
    const current = dragRef.current;
    if (!current) return;
    event.preventDefault(); // allows the drop
    event.dataTransfer.dropEffect = "move";
    const { favorites } = favState.current;
    const from = favorites.indexOf(current.symbol);
    const to = favorites.indexOf(symbol);
    const mark: DropMark = from === to || to === -1 ? null : from < to ? "after" : "before";
    if (current.over !== symbol || current.mark !== mark) setDrag({ ...current, over: symbol, mark });
  }, []);
  const onDrop = useCallback((symbol: string, event: DragEvent) => {
    event.preventDefault();
    const dragged = dragRef.current?.symbol ?? event.dataTransfer.getData(DRAG_TYPE);
    setDrag(null);
    if (!dragged || dragged === symbol) return;
    const { favorites, onFavoritesChange } = favState.current;
    const next = moveFavorite(favorites, dragged, symbol);
    if (next.join() !== favorites.join()) onFavoritesChange(next);
  }, []);
  const onDragEnd = useCallback(() => setDrag(null), []);

  // Import and export of the list as JSON (PRD §9)
  const fileRef = useRef<HTMLInputElement>(null);
  const [importNote, setImportNote] = useState<{ ok: boolean; text: string } | null>(null);
  const exportList = () => {
    const url = URL.createObjectURL(new Blob([exportFavorites(favorites)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "favorites.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const importList = async (file: File) => {
    const result = parseFavoritesImport(await file.text());
    if (!result.ok) {
      setImportNote({ ok: false, text: result.error });
      return;
    }
    onFavoritesChange(result.favorites);
    setImportNote({ ok: true, text: `Импортировано: ${result.favorites.length}` });
  };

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
  const keyState = useRef({ symbols, activeSymbol, onSelect, scrollTo: virtualizer.scrollToIndex, toggle });
  useEffect(() => {
    keyState.current = { symbols, activeSymbol, onSelect, scrollTo: virtualizer.scrollToIndex, toggle };
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "/" && !isEditable(event.target)) {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      // `S` stars or unstars the active symbol; by key position, so it works on the Russian layout too (Ы)
      if (event.code === "KeyS" && !event.shiftKey && !isEditable(event.target)) {
        event.preventDefault();
        keyState.current.toggle(keyState.current.activeSymbol);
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
            disabled={tab === "favorites"}
            onChange={(e) => setMinVolM(e.target.value)}
            className="h-7 w-12 rounded-md border border-input bg-transparent px-1 text-right text-xs outline-none focus-visible:border-ring disabled:opacity-50"
          />
          M
        </label>
      </div>

      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border px-2 text-xs" role="tablist" aria-label="Список активов">
        {(["all", "favorites"] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => pickTab(id)}
            className={`rounded-md px-2 py-1 ${tab === id ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"}`}
          >
            {id === "all" ? "Все" : `Избранное${favorites.length > 0 ? ` ${favorites.length}` : ""}`}
          </button>
        ))}
        {tab === "favorites" && (
          <span className="ml-auto flex items-center gap-1">
            <button type="button" onClick={() => fileRef.current?.click()} className="rounded-md px-2 py-1 text-muted-foreground hover:text-foreground" title="Заменить избранное списком из JSON-файла">
              Импорт
            </button>
            <button type="button" onClick={exportList} className="rounded-md px-2 py-1 text-muted-foreground hover:text-foreground" title="Скачать избранное JSON-файлом">
              Экспорт
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              aria-label="Файл избранного"
              data-testid="favorites-file"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = ""; // the same file can be picked again
                if (file) void importList(file);
              }}
            />
          </span>
        )}
      </div>
      {tab === "favorites" && importNote && (
        <p className={`border-b border-border px-3 py-1 text-[11px] ${importNote.ok ? "text-muted-foreground" : "text-red-400"}`} data-testid="favorites-import-note">
          {importNote.text}
        </p>
      )}

      <div className={`${COLUMNS} h-7 shrink-0 border-b border-border text-[11px] text-muted-foreground`} role="row">
        {HEADERS.map(({ key, label, align }) =>
          key === null || tab === "favorites" ? (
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

      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto [scrollbar-width:thin]" data-testid="asset-scroll">
        <div style={{ height: virtualizer.getTotalSize() }} className={`relative ${LIST_WIDTH}`}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = bySymbol.get(symbols[item.index]);
            return row ? (
              <AssetRow
                key={row.symbol} row={row} precision={precision[row.symbol]} active={row.symbol === activeSymbol}
                favorite={favoriteSet.has(row.symbol)} badge={badges.get(row.symbol)} draggable={tab === "favorites"}
                dropMark={drag && drag.over === row.symbol ? drag.mark : null} top={item.start}
                onSelect={onSelect} onToggleFavorite={toggle} onDragStart={onDragStart} onDragOver={onDragOver} onDrop={onDrop} onDragEnd={onDragEnd}
              />
            ) : null;
          })}
        </div>
        {symbols.length === 0 && (
          <p className="p-3 text-xs text-muted-foreground" data-testid="asset-empty">
            {loadError && rows.length === 0
              ? "Не удалось загрузить список"
              : rows.length === 0
                ? "Загрузка…"
                : tab === "favorites" && favorites.length === 0
                  ? "Избранного пока нет: ★ в строке или клавиша S"
                  : "Ничего не найдено"}
          </p>
        )}
      </div>

      {!connected && rows.length > 0 && (
        <p className="border-t border-border px-3 py-1 text-[11px] text-yellow-500" data-testid="asset-offline">
          Нет связи с сервером, цены устарели
        </p>
      )}
      {connected && lateSec !== null && (
        <p className="border-t border-border px-3 py-1 text-[11px] text-yellow-500" data-testid="asset-late">
          Цены отстают от биржи на {lateSec} с: импульсы, подсказки и алерты опаздывают
        </p>
      )}
    </div>
  );
}
