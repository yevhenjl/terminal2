// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { defaultSettings } from "@/lib/settings/schema";
import type { Settings } from "@/lib/types";

// lightweight-charts needs a real canvas; the layout is what this test is about
const chartProps = vi.fn();
vi.mock("@/components/chart/candle-chart", () => ({
  CandleChart: (props: { symbol: string; tf: string }) => {
    chartProps(props);
    return <div data-testid="candle-chart" />;
  },
}));

// the list talks to the server stream (EventSource); it has its own test
vi.mock("@/components/terminal/asset-list", () => ({
  AssetList: ({ onSelect }: { onSelect: (symbol: string) => void }) => (
    <button data-testid="pick-eth" onClick={() => onSelect("ETHUSDT")} />
  ),
}));

import Home from "./page";

// A tiny stand-in for the server: /api/settings keeps what was PUT, everything else is unreachable
let stored: Settings;
const puts: Partial<Settings>[] = [];
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (url === "/api/settings") {
    if (init?.method === "PUT") {
      const patch = JSON.parse(String(init.body)) as Partial<Settings>;
      puts.push(patch);
      stored = { ...stored, ...patch };
    }
    return new Response(JSON.stringify(stored));
  }
  return new Response("{}", { status: 503 });
});

beforeEach(() => {
  stored = defaultSettings();
  puts.length = 0;
  chartProps.mockClear();
  localStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("home page shows the Scalp Terminal title", () => {
  render(<Home />);
  expect(screen.getByRole("heading", { level: 1, name: "Scalp Terminal" })).toBeDefined();
});

test("layout has the top bar, the main chart and the right column", () => {
  render(<Home />);
  expect(screen.getByTestId("top-bar")).toBeDefined();
  expect(screen.getByTestId("main-chart")).toBeDefined();
  expect(screen.getByTestId("right-column")).toBeDefined();
});

test("the chart opens on the last symbol and timeframe saved on the server, not on the defaults first", async () => {
  stored = { ...defaultSettings(), lastSymbol: "ETHUSDT", defaultTf: "15m" };
  render(<Home />);
  await screen.findByTestId("candle-chart");
  expect(screen.getByTestId("symbol").textContent).toBe("ETHUSDT");
  expect(screen.getByTestId("tf-current").textContent).toBe("15m");
  // the chart never mounted for the default BTCUSDT / 5m while the settings were loading
  expect(chartProps.mock.calls.every(([p]) => p.symbol === "ETHUSDT" && p.tf === "15m")).toBe(true);
});

test("a link from the backtest opens its coin on 5m at the moment of the Signal, never the last symbol; a reload would not", async () => {
  stored = { ...defaultSettings(), lastSymbol: "ETHUSDT", defaultTf: "15m" };
  window.history.replaceState(null, "", "/?symbol=SOLUSDT&t=1763000123000&side=short");
  render(<Home />);
  await screen.findByTestId("candle-chart");
  const moment = { symbol: "SOLUSDT", t: 1_763_000_123_000, side: "short" };
  expect(chartProps.mock.calls.every(([p]) => p.symbol === "SOLUSDT" && p.tf === "5m")).toBe(true);
  expect(chartProps.mock.lastCall![0]).toMatchObject({ scrollTo: moment, moment });
  await waitFor(() => expect(puts).toContainEqual({ lastSymbol: "SOLUSDT", defaultTf: "5m" }));
  expect(window.location.search).toBe("");
});

test("a link from Telegram opens its coin on its timeframe, without a moment to scroll to", async () => {
  stored = { ...defaultSettings(), lastSymbol: "ETHUSDT", defaultTf: "5m" };
  window.history.replaceState(null, "", "/?symbol=SOLUSDT&tf=15m");
  render(<Home />);
  await screen.findByTestId("candle-chart");
  expect(chartProps.mock.calls.every(([p]) => p.symbol === "SOLUSDT" && p.tf === "15m")).toBe(true);
  expect(chartProps.mock.lastCall![0]).toMatchObject({ scrollTo: null, moment: null });
  expect(window.location.search).toBe("");
});

test("switching the timeframe saves it as the last timeframe", async () => {
  render(<Home />);
  await screen.findByTestId("candle-chart");
  fireEvent.click(screen.getByTestId("tf-current"));
  fireEvent.click(screen.getByTestId("tf-1h"));
  await waitFor(() => expect(puts).toContainEqual({ defaultTf: "1h" }));
});

test("choosing a symbol in the asset list switches to it and saves it as the last symbol", async () => {
  render(<Home />);
  await screen.findByTestId("candle-chart");
  fireEvent.click(screen.getByTestId("pick-eth"));
  expect(screen.getByTestId("symbol").textContent).toBe("ETHUSDT");
  await waitFor(() => expect(puts).toContainEqual({ lastSymbol: "ETHUSDT" }));
});

test("the gear opens the settings panel, Esc closes it, and an edit is saved on the server", async () => {
  render(<Home />);
  await screen.findByTestId("candle-chart");
  expect(screen.queryByTestId("settings-panel")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Настройки" }));
  const risk = screen.getByLabelText("Риск на сделку, USDT");
  fireEvent.change(risk, { target: { value: "42" } });
  fireEvent.blur(risk);
  await waitFor(() => expect(puts).toContainEqual({ riskUsdt: 42 }));

  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByTestId("settings-panel")).toBeNull();
});

test("the panel that was open when the page was left opens again; closing it forgets it", async () => {
  localStorage.setItem("scalp.view.lastPanel", "settings");
  render(<Home />);
  await screen.findByTestId("settings-panel");
  // The panel can be on screen a moment before its Esc listener (a passive effect) is attached, when
  // the settings fetch resolved outside act(): press again until it closes
  await waitFor(() => {
    fireEvent.keyDown(window, { key: "Escape" });
    expect(localStorage.getItem("scalp.view.lastPanel")).toBeNull();
  });
});

test("`R` (or К on the Russian layout) opens «Рекомендуемые», `R` again closes it; not while typing", async () => {
  render(<Home />);
  await screen.findByTestId("candle-chart");
  // the hotkey listener is a passive effect: it may attach a moment after the chart is on screen
  await waitFor(() => {
    if (!screen.queryByTestId("recommended-panel")) fireEvent.keyDown(window, { key: "к", code: "KeyR" });
    expect(screen.getByTestId("recommended-panel")).toBeDefined();
  });
  expect(screen.getByTestId("recommended-button").getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyDown(window, { key: "r", code: "KeyR" });
  expect(screen.queryByTestId("recommended-panel")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Настройки" }));
  fireEvent.keyDown(screen.getByLabelText("Риск на сделку, USDT"), { key: "r", code: "KeyR" });
  expect(screen.queryByTestId("recommended-panel")).toBeNull();
});

test("the gear sets the Impulse mode to «Волатильность» on the server", async () => {
  render(<Home />);
  await screen.findByTestId("candle-chart");
  fireEvent.click(screen.getByRole("button", { name: "Настройки" }));
  fireEvent.change(screen.getByLabelText("Импульс ≥5%/5m: считать"), { target: { value: "volatility" } });
  await waitFor(() => expect(puts).toContainEqual({ impulseMode: "volatility" }));
});

test("the chart hands its readings to the Hints: with a prop missing their rules would be silent for ever", async () => {
  render(<Home />);
  await screen.findByTestId("candle-chart");
  const props = chartProps.mock.lastCall![0];
  for (const name of ["onBookStatus", "onBookFrame", "onChartReader", "onTickSize"]) expect(props[name], name).toBeTypeOf("function");
});
