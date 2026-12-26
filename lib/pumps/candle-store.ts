import type Database from "better-sqlite3";
import type { Candle } from "@/lib/types";
import { DAY_MS, emptySeries, HOUR_MS, type HourSeries } from "./series";

const HOURS = 24;
const FIELDS = 5; // o, h, l, c, quote turnover

/** `pump_candles` and `pump_history`: a year of hourly candles, a row per symbol and UTC day. */
export class PumpCandleStore {
  private readonly get: Database.Statement;
  private readonly put: Database.Statement;
  private readonly range: Database.Statement;
  private readonly newest: Database.Statement;

  constructor(private readonly db: Database.Database) {
    this.get = db.prepare("SELECT data FROM pump_candles WHERE symbol = ? AND day = ?");
    this.put = db.prepare("INSERT INTO pump_candles (symbol, day, data) VALUES (?, ?, ?) ON CONFLICT (symbol, day) DO UPDATE SET data = excluded.data");
    this.range = db.prepare("SELECT day, data FROM pump_candles WHERE symbol = ? AND day >= ? ORDER BY day");
    this.newest = db.prepare("SELECT day, data FROM pump_candles WHERE symbol = ? ORDER BY day DESC LIMIT 1");
  }

  /** Writes closed hourly candles; hours already there are replaced. */
  write(symbol: string, candles: readonly Candle[]): void {
    const days = new Map<number, Candle[]>();
    for (const k of candles) {
      if (!k.closed) continue;
      const day = Math.floor(k.t / DAY_MS);
      days.set(day, [...(days.get(day) ?? []), k]);
    }
    this.db.transaction(() => {
      for (const [day, list] of days) {
        const old = this.get.get(symbol, day) as { data: Buffer } | undefined;
        const data = old ? Buffer.from(old.data) : Buffer.alloc(HOURS * FIELDS * 4);
        if (!old) for (let i = 0; i < HOURS * FIELDS; i++) data.writeFloatLE(NaN, i * 4);
        for (const k of list) {
          const at = ((k.t % DAY_MS) / HOUR_MS) * FIELDS;
          [k.o, k.h, k.l, k.c, k.qv].forEach((x, f) => data.writeFloatLE(x, (at + f) * 4));
        }
        this.put.run(symbol, day, data);
      }
    })();
  }

  /** `hours` hourly candles from `t0` (a UTC midnight). An hour without turnover has no price: the exchange repeats the last one. */
  read(symbol: string, t0: number, hours: number): HourSeries {
    const s = emptySeries(t0, hours);
    const first = t0 / DAY_MS;
    for (const { day, data } of this.range.all(symbol, first) as { day: number; data: Buffer }[]) {
      for (let hour = 0; hour < HOURS; hour++) {
        const i = (day - first) * HOURS + hour;
        const q = data.readFloatLE((hour * FIELDS + 4) * 4);
        if (i >= hours || !(q > 0)) continue;
        const at = (f: number) => data.readFloatLE((hour * FIELDS + f) * 4);
        s.o[i] = at(0); s.h[i] = at(1); s.l[i] = at(2); s.c[i] = at(3); s.q[i] = q;
      }
    }
    return s;
  }

  /** Open time of the newest candle; null when there is none. */
  lastTime(symbol: string): number | null {
    const row = this.newest.get(symbol) as { day: number; data: Buffer } | undefined;
    if (!row) return null;
    for (let hour = HOURS - 1; hour >= 0; hour--) {
      if (Number.isFinite(row.data.readFloatLE((hour * FIELDS + 3) * 4))) return row.day * DAY_MS + hour * HOUR_MS;
    }
    return null;
  }

  /** From when the symbol's history was asked for, ms; null while it never was. */
  loadedFrom(symbol: string): number | null {
    return (this.db.prepare("SELECT from_ts FROM pump_history WHERE symbol = ?").get(symbol) as { from_ts: number } | undefined)?.from_ts ?? null;
  }

  /** Every symbol whose history is loaded. */
  symbols(): string[] {
    return (this.db.prepare("SELECT symbol FROM pump_history").all() as { symbol: string }[]).map((r) => r.symbol);
  }

  setLoadedFrom(symbol: string, from: number): void {
    this.db.prepare("INSERT INTO pump_history (symbol, from_ts) VALUES (?, ?) ON CONFLICT (symbol) DO UPDATE SET from_ts = excluded.from_ts").run(symbol, from);
  }

  prune(before: number): void {
    this.db.prepare("DELETE FROM pump_candles WHERE day < ?").run(Math.floor(before / DAY_MS));
    // a coin delisted a year ago has no candles left and is forgotten
    this.db.prepare("DELETE FROM pump_history WHERE NOT EXISTS (SELECT 1 FROM pump_candles c WHERE c.symbol = pump_history.symbol)").run();
  }
}
