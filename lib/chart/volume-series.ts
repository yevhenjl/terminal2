import type { LineData, UTCTimestamp, WhitespaceData } from "lightweight-charts";
import { applyWarmup } from "@/lib/indicators/warmup";
import { candleDelta, cvd, type CvdAnchor } from "@/lib/indicators/delta";
import { projectVolume, shouldProject } from "@/lib/indicators/volume";
import type { Candle } from "@/lib/types";

export type VolumeUnit = "usdt" | "coins";

export const VOLUME_SMA_PERIOD = 20;
/** A bar above this multiple of SMA20 is anomalous volume (PRD §8). */
export const ANOMALY_MULT = 2;

const GREEN = "38, 166, 154";
const RED = "239, 83, 80";
const shades = (rgb: string) => ({
  normal: `rgba(${rgb}, 0.5)`, bright: `rgba(${rgb}, 1)`, tail: `rgba(${rgb}, 0.25)`,
});
/** Candle-coloured bars: normal, brighter for anomalous volume, and the see-through projection tail. */
export const volumeColors = { up: shades(GREEN), down: shades(RED) };

export interface VolumeBar { time: UTCTimestamp; value: number; color: string; }

export interface VolumeView {
  bars: VolumeBar[];
  /** SMA20 on every candle's time; whitespace until the warm-up is over. */
  sma: (LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>)[];
  /** The forming candle's volume expected at its close; null when none is shown. */
  projection: VolumeBar | null;
}

export interface VolumeViewOptions {
  unit: VolumeUnit;
  tfMs: number;
  /** Exchange time now, ms. */
  nowMs: number;
}

const valueOf = (c: Candle, unit: VolumeUnit) => (unit === "usdt" ? c.qv : c.v);
const shade = (c: Candle) => (c.c >= c.o ? volumeColors.up : volumeColors.down);
const seconds = (t: number) => (t / 1000) as UTCTimestamp;

/**
 * Everything the volume pane draws (PRD §8): USDT (`quoteAssetVolume`) or coin bars coloured by the
 * candle, SMA20 shown after the 3·N warm-up, bars above 2×SMA20 brighter, and for the forming candle
 * a semi-transparent tail up to the projected close volume. The forming candle is judged by its
 * projection when there is one, so an anomaly shows before the candle closes.
 */
export function buildVolumeView(candles: Candle[], { unit, tfMs, nowMs }: VolumeViewOptions): VolumeView {
  const values = candles.map((c) => valueOf(c, unit));
  const last = candles.length - 1;
  const lastCandle = candles[last];
  const elapsed = lastCandle ? nowMs - lastCandle.t : 0;
  const projected = lastCandle && !lastCandle.closed && shouldProject(elapsed, tfMs)
    ? projectVolume(values[last], elapsed, tfMs)
    : null;

  // Running sum of the last 20 volumes (the candle itself included)
  const smaRaw = values.map(() => 0);
  let sum = 0;
  values.forEach((v, i) => {
    sum += v - (i >= VOLUME_SMA_PERIOD ? values[i - VOLUME_SMA_PERIOD] : 0);
    smaRaw[i] = sum / Math.min(i + 1, VOLUME_SMA_PERIOD);
  });
  const smaShown = applyWarmup(smaRaw, VOLUME_SMA_PERIOD);

  const bars = candles.map((c, i): VolumeBar => {
    const sma = smaShown[i];
    const judged = i === last && projected !== null ? projected : values[i];
    const anomalous = sma !== null && judged > ANOMALY_MULT * sma;
    return { time: seconds(c.t), value: values[i], color: shade(c)[anomalous ? "bright" : "normal"] };
  });
  const sma = candles.map((c, i) => {
    const v = smaShown[i];
    return v === null ? { time: seconds(c.t) } : { time: seconds(c.t), value: v };
  });
  const projection = projected === null ? null : { time: seconds(lastCandle.t), value: projected, color: shade(lastCandle).tail };
  return { bars, sma, projection };
}

/** Modes of the volume pane (PRD §8): «Объём» (default), «Дельта», «CVD». */
export type VolumeMode = "volume" | "delta" | "cvd";

/** Delta bars around zero (PRD §8): green up = aggressive buys prevail, red down = sells. Always USDT. */
export function buildDeltaBars(candles: Candle[]): VolumeBar[] {
  return candles.map((c) => {
    const value = candleDelta(c);
    return { time: seconds(c.t), value, color: (value >= 0 ? volumeColors.up : volumeColors.down).normal };
  });
}

/** CVD line on every candle's time (PRD §8); whitespace before the anchor. Always USDT. */
export function buildCvdLine(candles: Candle[], anchor: CvdAnchor): (LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>)[] {
  const values = cvd(candles, anchor);
  return candles.map((c, i) => {
    const v = values[i];
    return v === null ? { time: seconds(c.t) } : { time: seconds(c.t), value: v };
  });
}
