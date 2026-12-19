// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { TickerRow } from "@/lib/screener/events";

const row = (symbol: string, quoteVolume24h: number): TickerRow => ({
  symbol, last: 1, change5mPct: null, change24hPct: 0, quoteVolume24h,
});
const feed = vi.hoisted(() => ({ rows: [] as TickerRow[] }));
vi.mock("@/lib/assets/use-asset-feed", () => ({
  useAssetFeed: () => ({ rows: feed.rows, connected: true, precision: {}, loadError: false }),
}));

import { AssetList } from "./asset-list";

feed.rows = [
  row("ETHUSDT", 5e9), row("BTCUSDT", 9e9), row("SOLUSDT", 1e9), row("WSOLUSDT", 5e7), row("DOGEUSDT", 2e6),
];

afterEach(cleanup);
const search = () => screen.getByRole("searchbox", { name: "Поиск" }) as HTMLInputElement;

test("`/` focuses the search box, unless the trader is typing somewhere else", () => {
  render(<AssetList activeSymbol="BTCUSDT" onSelect={() => {}} />);
  fireEvent.keyDown(document.body, { key: "/" });
  expect(document.activeElement).toBe(search());
});

test("Enter opens the first result; «иес» finds BTC", () => {
  const onSelect = vi.fn();
  render(<AssetList activeSymbol="ETHUSDT" onSelect={onSelect} />);
  fireEvent.change(search(), { target: { value: "иес" } });
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(onSelect).toHaveBeenCalledWith("BTCUSDT");
});

test("prefix matches come first: «sol» opens SOL before WSOL", () => {
  const onSelect = vi.fn();
  render(<AssetList activeSymbol="ETHUSDT" onSelect={onSelect} />);
  fireEvent.change(search(), { target: { value: "sol" } });
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(onSelect).toHaveBeenCalledWith("SOLUSDT");
});

test("↑ and ↓ move between assets in the order of the list (turnover by default)", () => {
  const onSelect = vi.fn();
  const { rerender } = render(<AssetList activeSymbol="BTCUSDT" onSelect={onSelect} />);
  fireEvent.keyDown(document.body, { key: "ArrowDown" });
  expect(onSelect).toHaveBeenLastCalledWith("ETHUSDT");
  rerender(<AssetList activeSymbol="ETHUSDT" onSelect={onSelect} />);
  fireEvent.keyDown(document.body, { key: "ArrowUp" });
  expect(onSelect).toHaveBeenLastCalledWith("BTCUSDT");
});

test("the 10M liquidity filter hides DOGE and can be lowered", () => {
  const onSelect = vi.fn();
  render(<AssetList activeSymbol="BTCUSDT" onSelect={onSelect} />);
  fireEvent.change(search(), { target: { value: "doge" } });
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("spinbutton", { name: "Минимальный оборот, млн USDT" }), { target: { value: "1" } });
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(onSelect).toHaveBeenCalledWith("DOGEUSDT");
});

test("clicking a header sorts by it; the same header again reverses", () => {
  const onSelect = vi.fn();
  render(<AssetList activeSymbol="BTCUSDT" onSelect={onSelect} />);
  fireEvent.click(screen.getByRole("button", { name: /Тикер/ })); // A–Z: BTC, ETH, SOL, WSOL
  fireEvent.keyDown(document.body, { key: "ArrowDown" });
  expect(onSelect).toHaveBeenLastCalledWith("ETHUSDT");
  fireEvent.click(screen.getByRole("button", { name: /Тикер/ })); // Z–A: WSOL, SOL, ETH, BTC
  fireEvent.keyDown(document.body, { key: "ArrowUp" });
  expect(onSelect).toHaveBeenLastCalledWith("ETHUSDT");
});

test("the list starts sorted by turnover: that header is the pressed one", () => {
  render(<AssetList activeSymbol="BTCUSDT" onSelect={() => {}} />);
  expect(screen.getByRole("button", { name: /Оборот/ }).closest("[aria-sort]")?.getAttribute("aria-sort")).toBe("descending");
});
