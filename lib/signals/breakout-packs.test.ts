import { expect, test } from "vitest";
import type { BreakoutRow } from "@/lib/screener/events";
import { splitPacks } from "./breakout-packs";

const M15 = 15 * 60_000;
const T0 = 2_000_000 * M15;
const row = (symbol: string, stateSince: number, state: BreakoutRow["state"] = "confirmed") => ({ id: symbol, symbol, side: "long", state, stateSince }) as BreakoutRow;
const names = (rows: BreakoutRow[]) => rows.map((r) => r.symbol);

test("four and more Breakouts confirmed by one candle are a pack; the others keep their order", () => {
  const rows = [row("A", T0 + 500), row("OWN", T0 - M15 + 500), row("B", T0 + 900), row("WAIT", T0 + 600, "breaking"), row("C", T0 + 1500), row("D", T0 + 700)];
  const { own, packs } = splitPacks(rows);
  expect(names(own)).toEqual(["OWN", "WAIT"]);
  expect(packs.map((p) => [p.t, names(p.rows)])).toEqual([[T0, ["A", "B", "C", "D"]]]);
});

test("three are no pack, and two candles are two packs, the newest first", () => {
  expect(splitPacks([row("A", T0), row("B", T0), row("C", T0)])).toMatchObject({ packs: [], own: [{ symbol: "A" }, { symbol: "B" }, { symbol: "C" }] });
  const two = [0, 1].flatMap((k) => ["A", "B", "C", "D"].map((s) => row(s + k, T0 + k * M15 + 300)));
  expect(splitPacks(two).packs.map((p) => p.t)).toEqual([T0 + M15, T0]);
});
