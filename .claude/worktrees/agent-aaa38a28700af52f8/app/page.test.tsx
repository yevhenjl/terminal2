// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

// lightweight-charts needs a real canvas; the layout is what this test is about
vi.mock("@/components/chart/candle-chart", () => ({
  CandleChart: () => <div data-testid="candle-chart" />,
}));

// the list talks to the server stream (EventSource); it has its own test
vi.mock("@/components/terminal/asset-list", () => ({
  AssetList: () => <div data-testid="asset-list" />,
}));

import Home from "./page";

afterEach(cleanup);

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
