import Database from "better-sqlite3";
import { expect, test } from "vitest";
import { migrate } from "@/lib/db/migrate";
import type { RatingEvent, ScalpRatingRow } from "./events";
import { RatingSnapshots } from "./snapshots";

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 20, 12);

const row = (rank: number, symbol: string): ScalpRatingRow => ({
  rank, symbol, sr: 80 - rank, srRaw: 81 - rank, side: "long", sideSince: null, sideFlips: 0, dSource: "hourReturn", signal: null,
  components: { eff: 0.5 }, points: { eff: 10 }, penalties: [{ code: "chop", points: 10 }],
  features: {
    er12: 0.5, costRatio: null, natr5: 0.5, rvolTod1h: 2, rvolSource: "tod", beta: 1.1, rs: 0.3, chop: 40, spreadBps: 1,
    quoteVol24h: 1e9, oiChg15m: null, oiChg1h: null, cvd1h: null, funding8h: null, hourReturnPct: 0.4,
  },
  reasons: ["ER 0.50"], expectancyR: null, hitRate: null, calibrated: false,
});

const event = (ts: number, rows: ScalpRatingRow[]): RatingEvent => ({
  ts, rows, scores: {}, betas: {}, warmup: { ready: 1, total: 1 }, calibrated: false, gaps: [],
});

test("one row set per minute: the first recalculation of a minute is written, the rest of the minute is not", () => {
  const db = new Database(":memory:");
  migrate(db);
  const snapshots = new RatingSnapshots(db);
  const rows = [row(1, "ETHUSDT"), row(2, "SOLUSDT")];
  expect(snapshots.record(event(T0 + 2_000, []))).toBe(false); // nothing rated yet: no snapshot, the minute stays open
  expect(snapshots.record(event(T0 + 7_000, rows))).toBe(true);
  for (let s = 12; s < 60; s += 5) expect(snapshots.record(event(T0 + s * 1000, rows))).toBe(false);
  expect(snapshots.record(event(T0 + MIN + 2_000, rows.slice(0, 1)))).toBe(true);

  const saved = db.prepare("SELECT ts, rank, symbol, sr, sr_raw, side, d_source, payload FROM rating_snapshots ORDER BY id").all() as {
    ts: number; rank: number; symbol: string; sr: number; sr_raw: number; side: string; d_source: string; payload: string;
  }[];
  expect(saved.map((r) => [r.ts, r.rank, r.symbol])).toEqual([
    [T0 + 7_000, 1, "ETHUSDT"], [T0 + 7_000, 2, "SOLUSDT"], [T0 + MIN + 2_000, 1, "ETHUSDT"],
  ]);
  expect(saved[0]).toMatchObject({ sr: 79, sr_raw: 80, side: "long", d_source: "hourReturn" });
  const payload = JSON.parse(saved[0].payload);
  expect(payload).toMatchObject({ components: { eff: 0.5 }, points: { eff: 10 }, penalties: [{ code: "chop", points: 10 }], reasons: ["ER 0.50"] });
  expect(payload.features.beta).toBe(1.1);
});

test("a restart within a minute writes no second row set; rows past the retention are deleted once an hour", () => {
  const db = new Database(":memory:");
  migrate(db);
  const rows = [row(1, "ETHUSDT")];
  const count = () => (db.prepare("SELECT COUNT(*) AS n FROM rating_snapshots").get() as { n: number }).n;
  expect(new RatingSnapshots(db, 1).record(event(T0 + 5_000, rows))).toBe(true);
  const restarted = new RatingSnapshots(db, 1);
  expect(restarted.record(event(T0 + 30_000, rows))).toBe(false);
  expect(count()).toBe(1);
  // a day and a minute later: the first write of the restarted writer prunes the old minute
  expect(restarted.record(event(T0 + 86_400_000 + MIN, rows))).toBe(true);
  expect((db.prepare("SELECT ts FROM rating_snapshots").all() as { ts: number }[]).map((r) => r.ts)).toEqual([T0 + 86_400_000 + MIN]);
});
