import { readFileSync, writeFileSync } from "node:fs";
import { writeLiquidationsRecording } from "./liquidations-recording";
import { writePumpedRecording, type Pump } from "./pumped-recording";

type KlineRow = (string | number)[];

const HOUR = 3_600_000;

/** Whole UTC days of the recorded 1h candles as 1d klines, the last (unfinished) day included as Binance does. */
export function dailyFromHourly(hourly: KlineRow[]): KlineRow[] {
  const days = new Map<number, KlineRow[]>();
  for (const k of hourly) {
    const day = Math.floor(Number(k[0]) / (24 * HOUR)) * 24 * HOUR;
    days.set(day, [...(days.get(day) ?? []), k]);
  }
  return [...days]
    .filter(([day, ks]) => Number(ks[0][0]) === day) // the recording starts in the middle of its first day
    .map(([day, ks]) => {
      const sum = (i: number) => String(ks.reduce((s, k) => s + Number(k[i]), 0));
      const high = Math.max(...ks.map((k) => Number(k[2])));
      const low = Math.min(...ks.map((k) => Number(k[3])));
      return [
        day, ks[0][1], String(high), String(low), ks.at(-1)![4], sum(5), day + 24 * HOUR - 1, sum(7),
        ks.reduce((s, k) => s + Number(k[8]), 0), sum(9), sum(10), "0",
      ];
    });
}

/**
 * The recording for the M2 smoke: the committed one with a synthetic pump (Impulse Signals, H05, a Price Alert
 * crossed by the server), the synthetic liquidations, and 1d klines of BTCUSDT summed from its recorded 1h ones
 * (the recording has no candles of the higher timeframes).
 */
export function writeM2Recording(out: string, pump: Pump, liquidationsAtMs: number): string {
  writePumpedRecording(out, pump);
  writeLiquidationsRecording(out, liquidationsAtMs, out);
  const lines = readFileSync(out, "utf8").trimEnd().split("\n");
  const at = lines.findIndex((line) => {
    if (!line.startsWith('{"type":"rest"')) return false;
    const e = JSON.parse(line) as { path: string; params: Record<string, string> };
    return e.path === "/fapi/v1/klines" && e.params.interval === "1h";
  });
  const hourly = JSON.parse(lines[at]) as { params: Record<string, string>; body: KlineRow[] };
  const daily = { ...hourly, params: { ...hourly.params, interval: "1d" }, body: dailyFromHourly(hourly.body) };
  writeFileSync(out, [...lines.slice(0, at + 1), JSON.stringify(daily), ...lines.slice(at + 1)].join("\n") + "\n");
  return out;
}
