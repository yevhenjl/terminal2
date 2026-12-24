// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { TickerRow } from "@/lib/screener/events";

const row = (symbol: string, quoteVolume24h: number): TickerRow => ({
  symbol, last: 1, change5mPct: null, change24hPct: 0, quoteVolume24h,
});
const feed = vi.hoisted(() => ({ rows: [] as TickerRow[], lateSec: null as number | null }));
vi.mock("@/lib/assets/use-asset-feed", () => ({
  useAssetFeed: () => ({ rows: feed.rows, connected: true, lateSec: feed.lateSec, precision: {}, loadError: false }),
}));

import { AssetList } from "./asset-list";

feed.rows = [
  row("ETHUSDT", 5e9), row("BTCUSDT", 9e9), row("SOLUSDT", 1e9), row("WSOLUSDT", 5e7), row("DOGEUSDT", 2e6),
];

afterEach(() => {
  cleanup();
  localStorage.clear();
});
const noFavs = { favorites: [] as string[], onFavoritesChange: () => {} };
const search = () => screen.getByRole("searchbox", { name: "Поиск" }) as HTMLInputElement;

test("`/` focuses the search box, unless the trader is typing somewhere else", () => {
  render(<AssetList activeSymbol="BTCUSDT" onSelect={() => {}} {...noFavs} />);
  fireEvent.keyDown(document.body, { key: "/" });
  expect(document.activeElement).toBe(search());
});

test("Enter opens the first result; «иес» finds BTC", () => {
  const onSelect = vi.fn();
  render(<AssetList activeSymbol="ETHUSDT" onSelect={onSelect} {...noFavs} />);
  fireEvent.change(search(), { target: { value: "иес" } });
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(onSelect).toHaveBeenCalledWith("BTCUSDT");
});

test("prefix matches come first: «sol» opens SOL before WSOL", () => {
  const onSelect = vi.fn();
  render(<AssetList activeSymbol="ETHUSDT" onSelect={onSelect} {...noFavs} />);
  fireEvent.change(search(), { target: { value: "sol" } });
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(onSelect).toHaveBeenCalledWith("SOLUSDT");
});

test("↑ and ↓ move between assets in the order of the list (turnover by default)", () => {
  const onSelect = vi.fn();
  const { rerender } = render(<AssetList activeSymbol="BTCUSDT" onSelect={onSelect} {...noFavs} />);
  fireEvent.keyDown(document.body, { key: "ArrowDown" });
  expect(onSelect).toHaveBeenLastCalledWith("ETHUSDT");
  rerender(<AssetList activeSymbol="ETHUSDT" onSelect={onSelect} {...noFavs} />);
  fireEvent.keyDown(document.body, { key: "ArrowUp" });
  expect(onSelect).toHaveBeenLastCalledWith("BTCUSDT");
});

test("the 10M liquidity filter hides DOGE and can be lowered", () => {
  const onSelect = vi.fn();
  render(<AssetList activeSymbol="BTCUSDT" onSelect={onSelect} {...noFavs} />);
  fireEvent.change(search(), { target: { value: "doge" } });
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("spinbutton", { name: "Минимальный оборот, млн USDT" }), { target: { value: "1" } });
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(onSelect).toHaveBeenCalledWith("DOGEUSDT");
});

test("clicking a header sorts by it; the same header again reverses", () => {
  const onSelect = vi.fn();
  render(<AssetList activeSymbol="BTCUSDT" onSelect={onSelect} {...noFavs} />);
  fireEvent.click(screen.getByRole("button", { name: /Тикер/ })); // A–Z: BTC, ETH, SOL, WSOL
  fireEvent.keyDown(document.body, { key: "ArrowDown" });
  expect(onSelect).toHaveBeenLastCalledWith("ETHUSDT");
  fireEvent.click(screen.getByRole("button", { name: /Тикер/ })); // Z–A: WSOL, SOL, ETH, BTC
  fireEvent.keyDown(document.body, { key: "ArrowUp" });
  expect(onSelect).toHaveBeenLastCalledWith("ETHUSDT");
});

test("the list starts sorted by turnover: that header is the pressed one", () => {
  render(<AssetList activeSymbol="BTCUSDT" onSelect={() => {}} {...noFavs} />);
  expect(screen.getByRole("button", { name: /Оборот/ }).closest("[aria-sort]")?.getAttribute("aria-sort")).toBe("descending");
});

const tab = (name: RegExp) => screen.getByRole("tab", { name });

test("`S` stars the active symbol and unstars it again, on the Russian layout too, but not while typing", () => {
  const onFavoritesChange = vi.fn();
  const { rerender } = render(<AssetList activeSymbol="SOLUSDT" onSelect={() => {}} favorites={["BTCUSDT"]} onFavoritesChange={onFavoritesChange} />);
  fireEvent.keyDown(document.body, { key: "ы", code: "KeyS" });
  expect(onFavoritesChange).toHaveBeenLastCalledWith(["BTCUSDT", "SOLUSDT"]);
  rerender(<AssetList activeSymbol="SOLUSDT" onSelect={() => {}} favorites={["BTCUSDT", "SOLUSDT"]} onFavoritesChange={onFavoritesChange} />);
  fireEvent.keyDown(document.body, { key: "s", code: "KeyS" });
  expect(onFavoritesChange).toHaveBeenLastCalledWith(["BTCUSDT"]);
  fireEvent.keyDown(search(), { key: "s", code: "KeyS" });
  expect(onFavoritesChange).toHaveBeenCalledTimes(2);
});

test("the «Избранное» tab walks the favorites in the trader's order, ignoring sort and the liquidity filter", () => {
  const onSelect = vi.fn();
  // DOGE is below the 10M filter, but the trader starred it
  render(<AssetList activeSymbol="DOGEUSDT" onSelect={onSelect} favorites={["DOGEUSDT", "SOLUSDT", "BTCUSDT", "GONEUSDT"]} onFavoritesChange={() => {}} />);
  fireEvent.click(tab(/Избранное/));
  expect(tab(/Избранное/).getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(document.body, { key: "ArrowDown" });
  expect(onSelect).toHaveBeenLastCalledWith("SOLUSDT");
  expect(screen.getByRole("spinbutton", { name: "Минимальный оборот, млн USDT" })).toHaveProperty("disabled", true);
  // search still works inside the tab
  fireEvent.change(search(), { target: { value: "btc" } });
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(onSelect).toHaveBeenLastCalledWith("BTCUSDT");
});

test("the tab the trader left on is restored", () => {
  render(<AssetList activeSymbol="BTCUSDT" onSelect={() => {}} {...noFavs} />);
  fireEvent.click(tab(/Избранное/));
  cleanup();
  render(<AssetList activeSymbol="BTCUSDT" onSelect={() => {}} {...noFavs} />);
  expect(tab(/Избранное/).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByTestId("asset-empty").textContent).toContain("Избранного пока нет");
});

test("import replaces the list with the file's; a broken file changes nothing", async () => {
  const onFavoritesChange = vi.fn();
  render(<AssetList activeSymbol="BTCUSDT" onSelect={() => {}} favorites={["BTCUSDT"]} onFavoritesChange={onFavoritesChange} />);
  fireEvent.click(tab(/Избранное/));
  const input = screen.getByTestId("favorites-file");
  const file = (text: string) => new File([text], "favorites.json", { type: "application/json" });
  fireEvent.change(input, { target: { files: [file("{ nope")] } });
  expect((await screen.findByTestId("favorites-import-note")).textContent).toBe("Файл не является JSON");
  expect(onFavoritesChange).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { files: [file('{"favorites":["SOLUSDT","ETHUSDT"]}')] } });
  await screen.findByText("Импортировано: 2");
  expect(onFavoritesChange).toHaveBeenCalledWith(["SOLUSDT", "ETHUSDT"]);
});

test("says that the prices are late, and by how much", () => {
  feed.lateSec = 98;
  const { rerender } = render(<AssetList activeSymbol="BTCUSDT" onSelect={() => {}} {...noFavs} />);
  expect(screen.getByTestId("asset-late").textContent).toContain("отстают от биржи на 98 с");
  feed.lateSec = null;
  rerender(<AssetList activeSymbol="ETHUSDT" onSelect={() => {}} {...noFavs} />);
  expect(screen.queryByTestId("asset-late")).toBeNull();
});
