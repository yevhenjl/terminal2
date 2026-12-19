// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { BreakoutRow, ImpulseRow } from "@/lib/screener/events";
import { RecommendedButton } from "./recommended-button";
import { RecommendedPanel } from "./recommended-panel";

afterEach(cleanup);

const row = (symbol: string, over: Partial<ImpulseRow> = {}): ImpulseRow => ({
  id: `id-${symbol}`, symbol, side: "long", state: "active", m5Pct: 5.53, r5Pct: 4.1, since: Date.now() - 1000, tailSince: null, oiChg15mPct: null, rvol5m: null, ...over,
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

const breakout = (symbol: string, over: Partial<BreakoutRow> = {}): BreakoutRow => ({
  id: `b-${symbol}`, symbol, side: "long", state: "breaking", level: 187.42, price: 187.8, distPct: 0.21, distAtr: 0.35, rvol: 2.4,
  oiChg3Pct: 1.8, strength: 78, overheated: false, since: Date.now() - 60_000, stateSince: Date.now() - 30_000, ...over,
});

test("Breakout tabs: long and short apart, by strength; status, level, distance, RVOL, ΔOI 45 min, strength", () => {
  render(
    <RecommendedPanel
      impulses={[]}
      breakouts={[
        breakout("SOLUSDT", { strength: 78 }),
        breakout("ETHUSDT", { strength: 85, state: "confirmed", overheated: true }),
        breakout("PEPEUSDT", { side: "short", state: "preparing", level: 0.0123456, distPct: -0.2, distAtr: -0.15, strength: 40, oiChg3Pct: null }),
      ]}
      warmup={{ ready: 120, total: 480 }}
      activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}}
    />,
  );
  expect(screen.getByTestId("recommended-tab-breakoutLong").textContent).toBe("Пробой ЛОНГ 2");
  expect(screen.getByTestId("recommended-tab-breakoutShort").textContent).toBe("Пробой ШОРТ 1");
  fireEvent.click(screen.getByTestId("recommended-tab-breakoutLong"));
  const rows = screen.getAllByTestId("breakout-row");
  expect(rows.map((r) => r.dataset.symbol)).toEqual(["ETHUSDT", "SOLUSDT"]);
  expect(rows[0].textContent).toContain("Подтверждён");
  expect(rows[0].textContent).toContain("перегрет");
  expect(rows[1].textContent).toContain("Пробой");
  expect(rows[1].textContent).toContain("187.42");
  expect(rows[1].textContent).toContain("+0.21% · +0.35");
  expect(rows[1].textContent).toContain("2.4×");
  expect(rows[1].textContent).toContain("+1.80%");
  expect(screen.getByTestId("breakout-warmup").textContent).toContain("120 из 480");

  fireEvent.click(screen.getByTestId("recommended-tab-breakoutShort"));
  const [short] = screen.getAllByTestId("breakout-row");
  expect(short.textContent).toContain("Готовится");
  expect(short.textContent).toContain("0.0123456");
  expect(short.textContent).toContain("-0.20% · -0.15");
});

test("a Breakout row click opens 5m with the level, a double click 15m", () => {
  const onOpenBreakout = vi.fn();
  render(
    <RecommendedPanel impulses={[]} breakouts={[breakout("SOLUSDT")]} activeSymbol="BTCUSDT" onSelect={() => {}} onOpenBreakout={onOpenBreakout} onClose={() => {}} initialTab="breakoutLong" />,
  );
  const row = screen.getByTestId("breakout-row");
  fireEvent.click(row);
  expect(onOpenBreakout).toHaveBeenLastCalledWith(expect.objectContaining({ symbol: "SOLUSDT", level: 187.42 }), "5m");
  fireEvent.doubleClick(row);
  expect(onOpenBreakout).toHaveBeenLastCalledWith(expect.objectContaining({ symbol: "SOLUSDT" }), "15m");
});

test("the Impulse tab shows the RVOL of the forming 5m candle", () => {
  render(<RecommendedPanel impulses={[row("SOLUSDT", { rvol5m: 3.17 })]} activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}} />);
  expect(screen.getByTestId("impulse-rvol").textContent).toBe("3.2×");
});
