import type Database from "better-sqlite3";
import { DEFAULTS } from "@/config/defaults";
import type { PriceAlert } from "@/lib/types";
import type { CrossState } from "./crossing";
import { alertFiring, type AlertFiring } from "./events";

const DAY_MS = 86_400_000;

/** An alert with the side of its level the price was last seen on, so a crossing while the server was down is not lost. */
export interface StoredAlert { alert: PriceAlert; cross: CrossState }

interface RawRow {
  id: string; symbol: string; kind: PriceAlert["kind"]; trigger_on: PriceAlert["trigger"]; tf: PriceAlert["tf"] | null; repeat: number;
  price: number; note: string | null; created_ts: number; fired_ts: number | null; active: number; side: CrossState["side"]; touched: number;
}

const fromRow = (r: RawRow): StoredAlert => ({
  alert: {
    id: r.id, symbol: r.symbol, kind: r.kind, trigger: r.trigger_on, repeat: r.repeat === 1, price: r.price, createdTs: r.created_ts,
    active: r.active === 1, ...(r.tf !== null && { tf: r.tf }), ...(r.note !== null && { note: r.note }), ...(r.fired_ts !== null && { firedTs: r.fired_ts }),
  },
  cross: { side: r.side, touched: r.touched === 1 },
});

/** The `alerts` table (PRD §13.4). Alerts that are over stay for `alerts.retentionDays`. */
export class AlertStore {
  private readonly upsert: Database.Statement;

  constructor(private readonly db: Database.Database) {
    this.upsert = db.prepare(
      `INSERT INTO alerts (id, symbol, kind, trigger_on, tf, repeat, price, note, created_ts, fired_ts, active, side, touched)
       VALUES (@id, @symbol, @kind, @trigger, @tf, @repeat, @price, @note, @createdTs, @firedTs, @active, @side, @touched)
       ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, trigger_on = excluded.trigger_on, tf = excluded.tf, repeat = excluded.repeat,
         price = excluded.price, note = excluded.note, fired_ts = excluded.fired_ts, active = excluded.active, side = excluded.side,
         touched = excluded.touched`,
    );
  }

  /** Every alert, the newest first. */
  all(): PriceAlert[] {
    return (this.db.prepare("SELECT * FROM alerts ORDER BY created_ts DESC, rowid DESC").all() as RawRow[]).map((r) => fromRow(r).alert);
  }

  active(): StoredAlert[] {
    return (this.db.prepare("SELECT * FROM alerts WHERE active = 1 ORDER BY created_ts, rowid").all() as RawRow[]).map(fromRow);
  }

  get(id: string): StoredAlert | null {
    const row = this.db.prepare("SELECT * FROM alerts WHERE id = ?").get(id) as RawRow | undefined;
    return row ? fromRow(row) : null;
  }

  save({ alert, cross }: StoredAlert): void {
    const { tf, note, firedTs, repeat, active, ...rest } = alert;
    this.upsert.run({
      ...rest, tf: tf ?? null, note: note ?? null, firedTs: firedTs ?? null, repeat: Number(repeat), active: Number(active),
      side: cross.side, touched: Number(cross.touched),
    });
  }

  saveFiring(firing: AlertFiring, cross: CrossState): void {
    this.db.transaction(() => {
      this.save({ alert: firing.alert, cross });
      this.db.prepare("UPDATE alerts SET last_firing = ? WHERE id = ?").run(JSON.stringify(firing), firing.alert.id);
    })();
  }

  /** The last firing of every alert that fired since `sinceTs`, oldest first. */
  firings(sinceTs: number): AlertFiring[] {
    const rows = this.db.prepare("SELECT last_firing FROM alerts WHERE fired_ts >= ? AND last_firing IS NOT NULL ORDER BY fired_ts")
      .all(sinceTs) as { last_firing: string }[];
    return rows.flatMap((r) => {
      const firing = alertFiring.safeParse(JSON.parse(r.last_firing));
      return firing.success ? [firing.data] : [];
    });
  }

  /** False when there was none. */
  remove(id: string): boolean {
    return this.db.prepare("DELETE FROM alerts WHERE id = ?").run(id).changes > 0;
  }

  prune(nowMs: number): void {
    this.db.prepare("DELETE FROM alerts WHERE active = 0 AND COALESCE(fired_ts, created_ts) < ?").run(nowMs - DEFAULTS.alerts.retentionDays * DAY_MS);
  }
}
