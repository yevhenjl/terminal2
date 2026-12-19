// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ImpulseRow } from "@/lib/screener/events";
import { RecommendedButton } from "./recommended-button";
import { RecommendedPanel } from "./recommended-panel";

afterEach(cleanup);

const row = (symbol: string, over: Partial<ImpulseRow> = {}): ImpulseRow => ({
  id: `id-${symbol}`, symbol, side: "long", state: "active", m5Pct: 5.53, r5Pct: 4.1, since: Date.now() - 1000, tailSince: null, oiChg15mPct: null, ...over,
});

test("rows show symbol, direction, M₅, R₅ and time, newest first; a tail row says how long ago", () => {
  const now = Date.now();
  render(
    <RecommendedPanel
      impulses={[
        row("SOLUSDT", { since: now - 7 * 60_000 - 5000, state: "tail", tailSince: now - 60_000 }),
        row("PEPEUSDT", { side: "short", m5Pct: -6.2, r5Pct: null, since: now - 1000 }),
      ]}
      activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}}
    />,
  );
  const rows = screen.getAllByTestId("impulse-row");
  expect(rows.map((r) => r.dataset.symbol)).toEqual(["PEPEUSDT", "SOLUSDT"]);
  expect(rows[0].textContent).toContain("▼ вниз");
  expect(rows[0].textContent).toContain("-6.20%");
  expect(rows[0].textContent).toContain("—");
  expect(rows[1].dataset.state).toBe("tail");
  expect(rows[1].textContent).toContain("+5.53%");
  expect(rows[1].textContent).toMatch(/сигнал 7 мин назад/);
});

test("a row click opens the symbol and the panel stays; Esc closes it", () => {
  const onSelect = vi.fn();
  const onClose = vi.fn();
  render(<RecommendedPanel impulses={[row("SOLUSDT")]} activeSymbol="BTCUSDT" onSelect={onSelect} onClose={onClose} />);
  fireEvent.click(screen.getByTestId("impulse-row"));
  expect(onSelect).toHaveBeenCalledWith("SOLUSDT");
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(onClose).toHaveBeenCalled();
});

test("an empty tab says so", () => {
  render(<RecommendedPanel impulses={[]} activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}} />);
  expect(screen.getByTestId("impulse-empty")).toBeTruthy();
});

test("the button shows the count and pulses (a new element) on every new Signal", () => {
  const { rerender } = render(<RecommendedButton count={0} pulse={0} open={false} onToggle={() => {}} />);
  const before = screen.getByTestId("recommended-count");
  expect(before.className).not.toContain("signal-pulse");
  rerender(<RecommendedButton count={2} pulse={1} open={false} onToggle={() => {}} />);
  const after = screen.getByTestId("recommended-count");
  expect(after.textContent).toBe("2");
  expect(after.className).toContain("signal-pulse");
  expect(after).not.toBe(before);
});

test("the ΔOI 15м column shows Bybit's change, or «нет данных» without it", () => {
  render(
    <RecommendedPanel
      impulses={[row("SOLUSDT", { oiChg15mPct: 2.5 }), row("DOGEUSDT", { since: Date.now() - 5000, oiChg15mPct: null })]}
      activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}}
    />,
  );
  const cells = screen.getAllByTestId("impulse-oi").map((c) => c.textContent);
  expect(cells).toEqual(["+2.50%", "нет данных"]);
});
