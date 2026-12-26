// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PumpList, PumpRow, PumpUnlock } from "@/lib/pumps/events";
import { usePumps } from "@/lib/pumps/use-pumps";
import { RecommendedPanel } from "./recommended-panel";

// the real hook, counted: the table calls it once in every render
vi.mock("@/lib/pumps/use-pumps", async (original) => {
  const real = await original<typeof import("@/lib/pumps/use-pumps")>();
  return { ...real, usePumps: vi.fn(real.usePumps) };
});

const NOW = Date.UTC(2026, 11, 26, 0, 30);
const HOUR = 3_600_000;
const row = (symbol: string, unlock: PumpUnlock | null = null): PumpRow => ({
  symbol, strong: true, pumpShare: 0.2, dumpShare: 0.3, calm: false, pumps: 5, bigPumps: 3, corr: 0.1, sincePumpDays: 1, change7dPct: 1, volumeGrowth: null,
  quoteVolume24h: 1e7, price: 1, support: null, resistance: null, unlock,
});
const list = (ts: number, ...rows: PumpRow[]): PumpList => ({ ts, rows, loaded: 9, total: 9, leftOut: 0 });

beforeEach(() => { vi.useFakeTimers({ now: NOW }); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function open(answer: PumpList) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(answer)));
  render(<RecommendedPanel impulses={[]} initialTab="pumps" activeSymbol="BTCUSDT" onSelect={() => {}} onClose={() => {}} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
}

test("days to an unlock are UTC days from now, whatever the age of the list", async () => {
  const at = (day: number, estimated: boolean): PumpUnlock => ({ ts: Date.UTC(2026, 11, day), sharePct: 3.14, estimated });
  await open(list(NOW - 40 * HOUR, row("AUSDT", at(26, false)), row("BUSDT", at(29, true))));
  const [today, later] = screen.getAllByTestId("pumps-unlock");
  expect(today.textContent).toBe("🔓 сегодня");
  expect(later.textContent).toBe("🔓 ≈3д");
  expect(today.title).toContain("22% случаев");
  expect(later.title).not.toContain("22%"); // measured on known unlocks only
});

test("a list older than two hours is marked", async () => {
  await open(list(NOW - HOUR, row("AUSDT")));
  expect(screen.queryByTestId("pumps-stale")).toBeNull();
  cleanup();
  await open(list(NOW - 3 * HOUR, row("AUSDT")));
  expect(screen.getByTestId("pumps-stale").textContent).toContain("Данные устарели");
});

test("coins left out are counted", async () => {
  await open({ ...list(NOW, row("AUSDT")), leftOut: 4 });
  expect(screen.getByTestId("pumps-left-out").textContent).toContain("не показано монет: 4");
});

test("the table is not rendered anew with every second of the panel", async () => {
  await open(list(NOW, row("AUSDT")));
  const renders = vi.mocked(usePumps).mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(vi.mocked(usePumps).mock.calls.length).toBe(renders);
});
