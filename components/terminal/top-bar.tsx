import { BookImbalance } from "@/components/terminal/book-imbalance";
import { ContextStrip } from "@/components/terminal/context-strip";
import { HeaderMarket } from "@/components/terminal/header-market";
import { TfSwitcher } from "@/components/terminal/tf-switcher";
import { Bell, BellOff, FlaskConical, Settings as GearIcon, Volume2, VolumeX } from "lucide-react";
import type { FeedStatus } from "@/lib/chart/candle-feed";
import type { LiveTicker } from "@/lib/chart/live-ticker";
import { usePriceLatency } from "@/lib/chart/use-live-ticker";
import type { Settings, TF } from "@/lib/types";

// Green: live. Yellow: connecting or reconnecting. Red: the connection keeps failing or data cannot be loaded.
const STATUS: Record<FeedStatus, { label: string; dot: string }> = {
  connecting: { label: "Подключение", dot: "bg-yellow-500" },
  live: { label: "Связь есть", dot: "bg-emerald-500" },
  reconnecting: { label: "переподключение", dot: "bg-yellow-500" },
  disconnected: { label: "Нет связи", dot: "bg-red-500" },
  error: { label: "Ошибка данных", dot: "bg-red-500" },
};

export interface TopBarProps {
  symbol: string;
  tf: TF;
  onTfChange: (tf: TF) => void;
  onOpenSettings: () => void;
  ticker: LiveTicker;
  /** Close of the newest kline, shown until the first trade arrives. */
  lastPrice: number | null;
  /** Decimal places of the symbol's tickSize, for the mark price; undefined until it is known. */
  pricePrecision?: number;
  status: FeedStatus;
  /** Exchange clock minus ours in ms, for the funding timer. */
  clockOffsetMs?: number;
  /** Clock offset against the exchange in ms when it is above 1 s (PRD §15), otherwise null. */
  clockWarningMs?: number | null;
  /** Signal sounds on (PRD §13.1); the button and `M` switch them. */
  soundOn?: boolean;
  onToggleSound?: () => void;
  /** Fib grid shown (PRD §7); the button and `F` switch it. */
  fibOn?: boolean;
  onToggleFib?: () => void;
  /** Fib anchor is the Swing Leg (PRD §7); the button and `Z` switch candle / Swing Leg. */
  fibLegOn?: boolean;
  onToggleFibAnchor?: () => void;
  /** Session and anchored VWAP shown (PRD §5); the button and `V` switch them. */
  vwapOn?: boolean;
  onToggleVwap?: () => void;
  /** Order book strip shown (PRD §6); the button and `B` switch it. */
  bookOn?: boolean;
  onToggleBook?: () => void;
  /** Order book heatmap shown on this timeframe (PRD §6); the button and `T` switch it. */
  heatmapOn?: boolean;
  onToggleHeatmap?: () => void;
  /** The 4h Sloping Lines shown; the button switches them. */
  slopingOn?: boolean;
  onToggleSloping?: () => void;
  /** The layer «Структура» shown; the button switches it. */
  structureOn?: boolean;
  onToggleStructure?: () => void;
  /** Higher-timeframe period levels (PRD §5): the switch «Уровни: 4ч · 1д · 1н · Выкл», `L` cycles it. */
  htfLevels?: Settings["htfLevels"];
  onHtfLevelsChange?: (value: Settings["htfLevels"]) => void;
  /** The bell (PRD §11.1): opens the session's hints, `Shift+H`; crossed out while the cards are hidden with `H`. */
  onToggleHints?: () => void;
  hintsOpen?: boolean;
  hintsHidden?: boolean;
  /** «Полоса контекста» BTC / ETH (PRD §4); a click opens the symbol. No strip when absent. */
  onOpenContext?: (symbol: string) => void;
}

const HTF_OPTIONS: { value: Settings["htfLevels"]; label: string }[] = [
  { value: "4h", label: "4ч" }, { value: "1d", label: "1д" }, { value: "1w", label: "1н" }, { value: "off", label: "Выкл" },
];

/** The page's heading; below 1760 px its room goes to the market data, and only screen readers get it. */
export function AppTitle() {
  return <h1 className="text-sm font-semibold tracking-tight whitespace-nowrap max-[1760px]:sr-only">Scalp Terminal</h1>;
}

export function TopBar({ symbol, tf, onTfChange, onOpenSettings, ticker, lastPrice, pricePrecision, status, clockOffsetMs = 0, clockWarningMs = null, soundOn, onToggleSound, fibOn, onToggleFib, fibLegOn, onToggleFibAnchor, vwapOn, onToggleVwap, bookOn, onToggleBook, heatmapOn, onToggleHeatmap, slopingOn, onToggleSloping, structureOn, onToggleStructure, htfLevels, onHtfLevelsChange, onToggleHints, hintsOpen, hintsHidden, onOpenContext }: TopBarProps) {
  const { label, dot } = STATUS[status];
  // PRD §15: price latency ≤ 1 s at home, ≤ 300 ms on a VPS from the event time; shown on hover, and read by the 24 h run (`bun run soak`)
  const latency = usePriceLatency(ticker, clockOffsetMs);
  // Everything fits from 1440 px (PRD §4). Three parts: the symbol's data and switches; the context strip, which takes what
  // is left and drops ETH first; the status and the panel buttons, which never shrink and so never leave the screen
  return (
    <header
      className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4"
      data-testid="top-bar"
    >
      <div className="flex min-w-0 items-center gap-3 overflow-x-clip whitespace-nowrap">
        <AppTitle />
        <span className="text-sm font-medium" data-testid="symbol">{symbol}</span>
        <TfSwitcher tf={tf} onChange={onTfChange} />
        <HeaderMarket ticker={ticker} fallbackPrice={lastPrice} precision={pricePrecision} clockOffsetMs={clockOffsetMs} />
        <div className="flex items-center gap-1">
          {onToggleFib && (
            <button
              type="button" onClick={onToggleFib} aria-pressed={!!fibOn} title="Сетка Фибоначчи (F)"
              className={`rounded-md border px-1.5 py-0.5 text-xs ${fibOn ? "border-[#f5c518] text-[#f5c518]" : "border-input text-muted-foreground hover:text-foreground"}`}
              data-testid="fib-toggle"
            >
              Фибо
            </button>
          )}
          {onToggleFibAnchor && (
            <button
              type="button" onClick={onToggleFibAnchor} aria-pressed={!!fibLegOn} title="Якорь Фибо: свеча / колено (Z)"
              className={`rounded-md border px-1.5 py-0.5 text-xs ${fibLegOn ? "border-[#f5c518] text-[#f5c518]" : "border-input text-muted-foreground hover:text-foreground"}`}
              data-testid="fib-anchor-toggle"
            >
              Колено
            </button>
          )}
          {onToggleVwap && (
            <button
              type="button" onClick={onToggleVwap} aria-pressed={!!vwapOn} title="VWAP сессии и привязанный (V; якорь — Alt+Shift+клик)"
              className={`rounded-md border px-1.5 py-0.5 text-xs ${vwapOn ? "border-[#4da3ff] text-[#4da3ff]" : "border-input text-muted-foreground hover:text-foreground"}`}
              data-testid="vwap-toggle"
            >
              VWAP
            </button>
          )}
          {onToggleBook && (
            <button
              type="button" onClick={onToggleBook} aria-pressed={!!bookOn} title="Полоса стакана (B)"
              className={`rounded-md border px-1.5 py-0.5 text-xs ${bookOn ? "border-[#26a69a] text-[#26a69a]" : "border-input text-muted-foreground hover:text-foreground"}`}
              data-testid="book-toggle"
            >
              Стакан
            </button>
          )}
          {onToggleHeatmap && (
            <button
              type="button" onClick={onToggleHeatmap} aria-pressed={!!heatmapOn} title="Тепловая карта стакана под свечами (T)"
              className={`rounded-md border px-1.5 py-0.5 text-xs ${heatmapOn ? "border-[#ff9100] text-[#ff9100]" : "border-input text-muted-foreground hover:text-foreground"}`}
              data-testid="heatmap-toggle"
            >
              Карта
            </button>
          )}
        </div>
        {onHtfLevelsChange && (
          <div className="text-xs leading-4" role="group" aria-label="Уровни старшего ТФ (L)" title="Уровни старшего ТФ (L)" data-testid="htf-levels">
            {/* beside the label, where the header has room left at 1440 px: in 12 px and wider gaps a long symbol pushes them out */}
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              Уровни
              {onToggleSloping && (
                <button
                  type="button" onClick={onToggleSloping} aria-pressed={!!slopingOn} title="4ч наклонные от трёх касаний. На истории преимущества нет"
                  className={slopingOn ? "text-[#c0ca33]" : "underline decoration-dotted underline-offset-2 hover:text-foreground"}
                  data-testid="sloping-toggle"
                >
                  Наклонные
                </button>
              )}
              {onToggleStructure && (
                <button
                  type="button" onClick={onToggleStructure} aria-pressed={!!structureOn}
                  title="Структура: равные минимумы и максимумы, BOS 15m, Order Block 1ч, сторона D1 и 4ч. На истории преимущества нет"
                  className={structureOn ? "text-[#4dd0e1]" : "underline decoration-dotted underline-offset-2 hover:text-foreground"}
                  data-testid="structure-toggle"
                >
                  Структура
                </button>
              )}
            </div>
            <div className="-ml-1 flex items-center">
              {HTF_OPTIONS.map(({ value, label }) => (
                <button
                  key={value} type="button" onClick={() => onHtfLevelsChange(value)} aria-pressed={htfLevels === value}
                  className={`-my-0.5 rounded px-1 py-0.5 ${htfLevels === value ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:text-foreground"}`}
                  data-testid={`htf-levels-${value}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
        {bookOn && <BookImbalance symbol={symbol} />}
      </div>
      {onOpenContext && <ContextStrip symbol={symbol} onOpen={onOpenContext} />}
      <div className="ml-auto flex shrink-0 items-center gap-3">
        {clockWarningMs !== null && (
          <span className="w-32 text-xs leading-4 text-yellow-500" data-testid="clock-warning">
            Часы расходятся с биржей на {(Math.abs(clockWarningMs) / 1000).toFixed(1)} с
          </span>
        )}
        <span
          className="flex items-center gap-2 text-xs leading-4 text-muted-foreground"
          data-testid="connection"
          title={latency ? `Задержка цены: p50 ${latency.p50} мс, p95 ${latency.p95} мс (${latency.count} сделок)` : undefined}
          data-latency-p50={latency?.p50} data-latency-p95={latency?.p95}
        >
          <span className={`size-2 shrink-0 rounded-full ${dot}`} aria-hidden />
          <span className="w-min">{label}</span>
        </span>
        {onToggleSound && (
          <button
            type="button" onClick={onToggleSound} aria-pressed={!!soundOn}
            aria-label="Звук сигналов (M)" title={soundOn ? "Звук сигналов включён (M)" : "Звук сигналов выключен (M)"}
            className={soundOn ? "text-muted-foreground hover:text-foreground" : "text-yellow-500 hover:text-yellow-400"}
            data-testid="sound-toggle" data-sound={soundOn ? "on" : "off"}
          >
            {soundOn ? <Volume2 className="size-4" aria-hidden /> : <VolumeX className="size-4" aria-hidden />}
          </button>
        )}
        {/* a page load, not a soft navigation: that would keep the whole terminal alive behind the other page */}
        <a href="/backtest" aria-label="Бэктест" title="Бэктест" className="text-muted-foreground hover:text-foreground" data-testid="backtest-link">
          <FlaskConical className="size-4" aria-hidden />
        </a>
        {onToggleHints && (
          <button
            type="button" onClick={onToggleHints} aria-pressed={!!hintsOpen} aria-label="История подсказок (Shift+H)"
            title={hintsHidden ? "История подсказок (Shift+H). Карточки скрыты, H — показать" : "История подсказок (Shift+H)"}
            className={hintsHidden ? "text-yellow-500 hover:text-yellow-400" : "text-muted-foreground hover:text-foreground"}
            data-testid="hints-button" data-hints={hintsHidden ? "hidden" : "shown"}
          >
            {hintsHidden ? <BellOff className="size-4" aria-hidden /> : <Bell className="size-4" aria-hidden />}
          </button>
        )}
        <button
          type="button" onClick={onOpenSettings} aria-label="Настройки" title="Настройки"
          className="text-muted-foreground hover:text-foreground" data-testid="settings-button"
        >
          <GearIcon className="size-4" aria-hidden />
        </button>
      </div>
    </header>
  );
}
