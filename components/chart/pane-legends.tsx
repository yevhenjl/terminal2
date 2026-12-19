"use client";

import { useSyncExternalStore } from "react";
import { DEFAULTS } from "@/config/defaults";
import { formatCompact, oiDeltas, type OiUnit } from "@/lib/chart/oi-series";
import type { OiFeed, OiSnapshot } from "@/lib/chart/oi-feed";
import type { VolumeUnit } from "@/lib/chart/volume-series";
import type { OiSource } from "@/lib/exchange/binance/open-interest";

const EMPTY: OiSnapshot = { points: [], loaded: false, exhausted: false, bybit: null, bybitLive: null };
const noop = () => () => {};
const DASH = "—";
const UNIT_OPTIONS: ["usdt" | "coins", string][] = [["usdt", "USDT"], ["coins", "монеты"]];
const SOURCE_OPTIONS: [OiSource, string][] = [["binance", "Binance"], ["sum", "Сумма"]];

const legendBox = "pointer-events-none absolute left-2 z-10 flex items-center gap-3 rounded bg-background/70 px-2 py-0.5 text-xs text-muted-foreground";

function UnitToggle<U extends string>(
  { testId, value, options, onChange }: { testId: string; value: U; options: [U, string][]; onChange: (unit: U) => void },
) {
  return (
    <span className="pointer-events-auto inline-flex overflow-hidden rounded border border-border" data-testid={testId}>
      {options.map(([unit, label]) => (
        <button
          key={unit} type="button" aria-pressed={value === unit} data-testid={`${testId}-${unit}`}
          onClick={() => onChange(unit)}
          className={`px-1.5 ${value === unit ? "bg-accent text-foreground" : "hover:text-foreground"}`}
        >
          {label}
        </button>
      ))}
    </span>
  );
}

const percent = (value: number | null) =>
  value === null ? DASH : `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
const tone = (value: number | null) => (value === null || value === 0 ? "" : value > 0 ? "text-emerald-500" : "text-red-500");

export interface VolumeLegendProps {
  top: number;
  unit: VolumeUnit;
  onUnitChange: (unit: VolumeUnit) => void;
  /** Volume of the newest candle in the shown unit, and SMA20 (null while warming up). */
  value: number | null;
  sma: number | null;
}

/** Top-left of the volume pane (PRD §8): current volume, SMA20 and the USDT / coins switch. */
export function VolumeLegend({ top, unit, onUnitChange, value, sma }: VolumeLegendProps) {
  return (
    <div className={legendBox} style={{ top: top + 2 }} data-testid="volume-legend">
      <span>Объём</span>
      <span className="font-mono tabular-nums text-foreground" data-testid="volume-value">{value === null ? DASH : formatCompact(value)}</span>
      <span>SMA20 <span className="font-mono tabular-nums" data-testid="volume-sma">{sma === null ? DASH : formatCompact(sma)}</span></span>
      <UnitToggle
        testId="volume-unit" value={unit} onChange={onUnitChange}
        options={UNIT_OPTIONS}
      />
    </div>
  );
}

export interface OiLegendProps {
  top: number;
  feed: OiFeed | null;
  unit: OiUnit;
  onUnitChange: (unit: OiUnit) => void;
  source: OiSource;
  onSourceChange: (source: OiSource) => void;
  candleMs: number;
  stepMs: number;
}

/**
 * Top-left of the OI pane (PRD §8): current OI, its change over 1, 3 and 12 candles, the Binance / «Сумма
 * Binance + Bybit» switch and the USDT / coins switch. Without Bybit the sum is «нет данных» (ADR-0001).
 */
export function OiLegend({ top, feed, unit, onUnitChange, source, onSourceChange, candleMs, stepMs }: OiLegendProps) {
  const snapshot = useSyncExternalStore(feed?.subscribe ?? noop, feed?.snapshot ?? (() => EMPTY), () => EMPTY);
  const last = snapshot.points.at(-1);
  const deltas = oiDeltas(snapshot.points, unit, candleMs, stepMs);
  const empty = snapshot.loaded && snapshot.points.length === 0;
  return (
    <div className={legendBox} style={{ top: top + 2 }} data-testid="oi-legend">
      <span>Open Interest</span>
      <span className="font-mono tabular-nums text-foreground" data-testid="oi-value">
        {last ? formatCompact(unit === "usdt" ? last.oiUsdt : last.oi) : DASH}
      </span>
      {DEFAULTS.oi.deltaCandles.map((n) => (
        <span key={n} title={`Изменение за ${n} свеч.`}>
          Δ{n} <span className={`font-mono tabular-nums ${tone(deltas[n])}`} data-testid={`oi-delta-${n}`}>{percent(deltas[n])}</span>
        </span>
      ))}
      {(snapshot.exhausted || empty) && (
        <span data-testid="oi-no-data" title={snapshot.bybit === "unavailable" ? "Bybit недоступен" : undefined}>нет данных</span>
      )}
      {snapshot.bybit !== "unavailable" && snapshot.bybitLive === "unavailable" && (
        <span data-testid="oi-bybit-live-missing" title="Bybit недоступен: последняя точка суммы не обновляется">Bybit: нет данных</span>
      )}
      {snapshot.bybit === "absent" && (
        <span data-testid="oi-bybit-absent" title="Символа нет на Bybit: сумма равна OI Binance">нет на Bybit</span>
      )}
      <UnitToggle
        testId="oi-source" value={source} onChange={onSourceChange}
        options={SOURCE_OPTIONS}
      />
      <UnitToggle
        testId="oi-unit" value={unit} onChange={onUnitChange}
        options={UNIT_OPTIONS}
      />
    </div>
  );
}
