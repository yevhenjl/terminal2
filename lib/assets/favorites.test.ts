import { expect, test } from "vitest";
import { exportFavorites, moveFavorite, parseFavoritesImport, toggleFavorite } from "./favorites";

test("toggle adds at the end and removes in place", () => {
  expect(toggleFavorite(["BTCUSDT"], "ETHUSDT")).toEqual(["BTCUSDT", "ETHUSDT"]);
  expect(toggleFavorite(["BTCUSDT", "ETHUSDT", "SOLUSDT"], "ETHUSDT")).toEqual(["BTCUSDT", "SOLUSDT"]);
});

test("move: dragged down lands after the target, dragged up before it", () => {
  const list = ["A1", "B1", "C1", "D1"];
  expect(moveFavorite(list, "A1", "C1")).toEqual(["B1", "C1", "A1", "D1"]);
  expect(moveFavorite(list, "D1", "B1")).toEqual(["A1", "D1", "B1", "C1"]);
  expect(moveFavorite(list, "A1", "D1")).toEqual(["B1", "C1", "D1", "A1"]);
  expect(moveFavorite(list, "B1", "B1")).toEqual(list);
  expect(moveFavorite(list, "Z1", "B1")).toEqual(list);
});

test("an exported list imports back to the same list, order included", () => {
  const list = ["SOLUSDT", "1000PEPEUSDT", "龙虾USDT", "BTCUSDT"];
  expect(parseFavoritesImport(exportFavorites(list))).toEqual({ ok: true, favorites: list });
});

test("import takes a bare array, upper-cases and drops repeats", () => {
  expect(parseFavoritesImport('["solusdt", "BTCUSDT", "SOLUSDT"]')).toEqual({ ok: true, favorites: ["SOLUSDT", "BTCUSDT"] });
  expect(parseFavoritesImport("[]")).toEqual({ ok: true, favorites: [] });
});

test("a file that is not a favorites list is refused as a whole", () => {
  expect(parseFavoritesImport("nope")).toMatchObject({ ok: false });
  expect(parseFavoritesImport('{"other": 1}')).toMatchObject({ ok: false });
  expect(parseFavoritesImport('["BTCUSDT", 5]')).toMatchObject({ ok: false });
  expect(parseFavoritesImport('["BTC-USDT"]')).toMatchObject({ ok: false });
});
