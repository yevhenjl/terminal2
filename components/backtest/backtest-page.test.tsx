// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BacktestResult } from "@/lib/backtest/client";
import { defaultSettings } from "@/lib/settings/schema";
import type { BacktestRunSummary, BacktestTrade } from "@/lib/types";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));
// lightweight-charts needs a real canvas
vi.mock("@/components/backtest/r-curve-chart", () => ({
  RCurveChart: ({ curves }: { curves: { event: string }[] }) => <div data-testid="r-curve">{curves.map((c) => c.event).join(" ")}</div>,
}));

import { BacktestPage } from "./backtest-page";

const params: BacktestResult["params"] = {
  symbols: ["AUSDT"], from: Date.parse("2026-11-01"), to: Date.parse("2026-11-08"), events: ["breakout15m", "impulse5m"], kTp: 1, kSl: 1,
  horizonBars: 12, feeBps: 5, slippageBps: 3, impulseMode: "move", execution: "takerTaker", baseline: false,
};
const trade = (over: Partial<BacktestTrade>): BacktestTrade => ({
  runId: "r1", symbol: "AUSDT", event: "impulse5m", side: "long", signalTs: params.from, entryTs: params.from, entry: 100, exitTs: params.from + 60_000,
  exit: 101, atr: 1, outcome: 1, r: 1, strength: null, ...over,
});
const metrics = { n: 1, hitRate: 1, breakEvenHitRate: 0.56, avgR: 0.87, expectancy: 0.87, profitFactor: null, maxDdR: 0, avgMinutes: 1 };
const result = (over: Partial<BacktestResult>): BacktestResult => ({
  runId: "r1", params, symbols: ["AUSDT"], status: "done", progress: 1, calibration: [], gaps: [], skipped: { unfinished: 0, hole: 0, noAtr: 0 },
  disabled: [{ component: "Стакан", effect: "нет" }], warnings: ["Не за все дни есть свечи: AUSDT"],
  metrics: { impulse5m: metrics, "breakout15m:breaking": { ...metrics, avgR: -0.4 } },
  trades: [trade({}), trade({ event: "breakout15m:breaking", r: -1, outcome: -1, strength: 71 })], ...over,
});

class FakeEventSource extends EventTarget {
  static CLOSED = 2;
  static last: FakeEventSource | null = null;
  readyState = 1;
  constructor(readonly url: string) { super(); FakeEventSource.last = this; }
  close() { this.readyState = 2; }
  progress(data: object) { act(() => { this.dispatchEvent(new MessageEvent("progress", { data: JSON.stringify(data) })); }); }
}

/** The server: its runs by id, and how it answers a start. */
let runs: Map<string, BacktestResult>;
let onStart: () => Response;
const calls: { method: string; url: string; body?: unknown }[] = [];
const summary = ({ runId, params, status, progress, error, trades }: BacktestResult): BacktestRunSummary =>
  ({ runId, params, status, progress, ...(error && { error }), createdTs: 0, n: trades.length });

beforeEach(() => {
  runs = new Map();
  calls.length = 0;
  window.history.replaceState(null, "", "/backtest");
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url !== "/api/settings") calls.push({ method, url, ...(init?.body && { body: JSON.parse(String(init.body)) }) });
    if (url === "/api/settings") return Response.json({ ...defaultSettings(), favorites: ["SOLUSDT", "ETHUSDT"], takerFeeBps: 4 });
    if (url === "/api/backtest") return method === "POST" ? onStart() : Response.json({ runs: [...runs.values()].map(summary) });
    const run = runs.get(url.split("/")[3].split("?")[0]);
    return run ? Response.json(run) : Response.json({}, { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const start = async () => fireEvent.click(await screen.findByRole("button", { name: "Запустить" }));

test("the form starts a run with the trader's coins and fee; its progress, then its report", async () => {
  onStart = () => {
    runs.set("r1", result({ status: "running", progress: 0, metrics: {}, trades: [] }));
    return Response.json({ runId: "r1" }, { status: 202 });
  };
  render(<BacktestPage />);
  await screen.findByTestId("backtest-empty");
  fireEvent.change(await screen.findByLabelText("Первый день"), { target: { value: "2026-11-01" } });
  fireEvent.change(screen.getByLabelText("Последний день"), { target: { value: "2026-11-07" } });
  fireEvent.change(screen.getByLabelText("Тейк, × ATR₅"), { target: { value: "1.5" } });
  await start();
  await screen.findByTestId("backtest-running");
  expect(calls.find((c) => c.method === "POST")!.body).toEqual({
    symbols: ["SOLUSDT", "ETHUSDT"], from: params.from, to: params.to, events: ["impulse5m", "breakout15m"],
    kTp: 1.5, kSl: 1, horizonBars: 12, feeBps: 4, slippageBps: 3,
  });
  expect((screen.getByRole("button", { name: "Прогон идёт" }) as HTMLButtonElement).disabled).toBe(true);

  await waitFor(() => expect(FakeEventSource.last?.url).toBe("/api/backtest/r1/stream"));
  FakeEventSource.last!.progress({ runId: "r1", status: "running", progress: 0.426 });
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");
  runs.set("r1", result({}));
  FakeEventSource.last!.progress({ runId: "r1", status: "done", progress: 1 });
  await screen.findByTestId("backtest-report");
  expect(FakeEventSource.last!.readyState).toBe(2);
  expect(window.location.search).toBe("?run=r1");
  await waitFor(() => expect(screen.getByTestId("run-row").dataset.status).toBe("done"));
});

test("the latest run opens by itself; a click on an event cuts the rest to it and is kept in the address", async () => {
  runs.set("r1", result({}));
  render(<BacktestPage />);
  await screen.findByTestId("backtest-report");
  expect(screen.getByTestId("backtest-warning").textContent).toContain("Не за все дни");
  expect(screen.getAllByTestId("metrics-row").map((r) => r.dataset.event)).toEqual(["impulse5m", "breakout15m:breaking"]);
  expect(screen.getByTestId("r-curve").textContent).toBe("impulse5m breakout15m:breaking");
  expect(screen.getAllByTestId("decile-row")).toHaveLength(1);
  // the form starts from that run
  expect((screen.getByLabelText("Монеты через запятую") as HTMLTextAreaElement).value).toBe("A");
  expect((screen.getByLabelText("Последний день") as HTMLInputElement).value).toBe("2026-11-07");
  expect((screen.getByLabelText("Комиссия стороны, %") as HTMLInputElement).value).toBe("0.05");
  fireEvent.click(screen.getByRole("button", { name: "Импульс" }));
  expect(screen.getByTestId("r-curve").textContent).toBe("impulse5m");
  expect(screen.getByRole("heading", { name: "Сделки: 1" })).toBeDefined();
  expect(screen.queryAllByTestId("decile-row")).toHaveLength(0);
  expect(window.location.search).toBe("?run=r1&event=impulse5m");
  fireEvent.click(screen.getByRole("button", { name: "Импульс" }));
  expect(screen.getByRole("heading", { name: "Сделки: 2" })).toBeDefined();
});

test("while another run is going a new one is not started: that one is shown, with a word on it", async () => {
  runs.set("old", result({ runId: "old" }));
  window.history.replaceState(null, "", "/backtest?run=old");
  render(<BacktestPage />);
  await screen.findByTestId("backtest-report");
  runs.set("other", result({ runId: "other", status: "running", progress: 0.3, trades: [] }));
  onStart = () => Response.json({ error: "busy", runId: "other" }, { status: 409 });
  await start();
  expect((await screen.findByTestId("backtest-notice")).textContent).toContain("новый не начат");
  expect((await screen.findByRole("progressbar")).getAttribute("aria-valuenow")).toBe("30");
  fireEvent.click(screen.getByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(calls).toContainEqual({ method: "DELETE", url: "/api/backtest/other" }));
});

test("what cannot be run is told at the form, what the server refuses above the result", async () => {
  render(<BacktestPage />);
  const coins = await screen.findByLabelText("Монеты через запятую");
  fireEvent.change(coins, { target: { value: "BTC, E-TH" } });
  await start();
  expect(screen.getByTestId("form-problem").textContent).toContain("E-TH");
  expect(calls.some((c) => c.method === "POST")).toBe(false);
  fireEvent.change(coins, { target: { value: "BTC" } });
  onStart = () => Response.json({ error: "нужен более ранний" }, { status: 400 });
  await start();
  expect((await screen.findByTestId("backtest-error")).textContent).toContain("нужен более ранний");
  expect(screen.queryByTestId("form-problem")).toBeNull();
});

test("a run the server does not know, and one that failed", async () => {
  window.history.replaceState(null, "", "/backtest?run=gone");
  runs.set("bad", result({ runId: "bad", status: "error", error: "Прогон отменён", metrics: {}, trades: [] }));
  render(<BacktestPage />);
  await screen.findByTestId("backtest-missing");
  fireEvent.click(await screen.findByTestId("run-row"));
  expect((await screen.findByTestId("backtest-failed")).textContent).toContain("Прогон отменён");
});
