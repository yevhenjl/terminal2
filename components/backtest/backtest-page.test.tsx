// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DEFAULTS } from "@/config/defaults";
import { backtestRequest, GRID } from "@/lib/backtest/params";
import { defaultSettings } from "@/lib/settings/schema";
import type { BacktestReport, BacktestRunSummary, BacktestTrade, RatingCalibration, ReversalReport, Settings } from "@/lib/types";

type BacktestResult = BacktestReport & { trades: BacktestTrade[] };

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));
// lightweight-charts needs a real canvas
vi.mock("@/components/backtest/r-curve-chart", () => ({
  RCurveChart: ({ curves }: { curves: { event: string }[] }) => <div data-testid="r-curve">{curves.map((c) => c.event).join(" ")}</div>,
}));

import { BacktestPage } from "./backtest-page";
import { calibrationReasons } from "./calibration-view";
import { reversalReasons } from "./reversal-view";

const params: BacktestResult["params"] = backtestRequest.parse({ symbols: ["AUSDT"], from: Date.parse("2026-11-01"), to: Date.parse("2026-11-08") });
const trade = (over: Partial<BacktestTrade>): BacktestTrade => ({
  runId: "r1", symbol: "AUSDT", event: "impulse5m", side: "long", signalTs: params.from, entryTs: params.from, entry: 100, exitTs: params.from + 60_000,
  exit: 101, atr: 1, outcome: 1, r: 1, strength: null, ...over,
});
const metrics = { n: 1, hitRate: 1, breakEvenHitRate: 0.56, avgR: 0.87, expectancy: 0.87, profitFactor: null, maxDdR: 0, avgMinutes: 1 };
const result = (over: Partial<BacktestResult>): BacktestResult => ({
  runId: "r1", params, symbols: ["AUSDT"], status: "done", progress: 1, calibration: [], rating: null, reversal: null, grid: [], gaps: [], skipped: { unfinished: 0, hole: 0, noAtr: 0, unfilled: 0 },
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
let onApply: () => Response;
let settings: Partial<Settings>;
/** Requests that the server answers with 503. */
let down: (method: string, url: string) => boolean;
const calls: { method: string; url: string; body?: unknown }[] = [];
const summary = ({ runId, params, status, progress, error, trades }: BacktestResult): BacktestRunSummary =>
  ({ runId, params, status, progress, ...(error && { error }), createdTs: 0, n: trades.length });

beforeEach(() => {
  runs = new Map();
  calls.length = 0;
  settings = {};
  down = () => false;
  window.history.replaceState(null, "", "/backtest");
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url !== "/api/settings") calls.push({ method, url, ...(init?.body && { body: JSON.parse(String(init.body)) }) });
    if (down(method, url)) return Response.json({}, { status: 503 });
    if (url === "/api/settings") return Response.json({ ...defaultSettings(), favorites: ["SOLUSDT", "ETHUSDT"], takerFeeBps: 4, ...settings });
    if (url === "/api/backtest") return method === "POST" ? onStart() : Response.json({ runs: [...runs.values()].map(summary) });
    if (url.endsWith("/calibration")) return onApply();
    const { pathname, searchParams } = new URL(url, "http://localhost");
    const run = runs.get(pathname.split("/")[3]);
    if (!run) return Response.json({}, { status: 404 });
    const { trades, ...report } = run;
    const wanted = trades.filter((t) => searchParams.getAll("event").includes(t.event)).slice(0, Number(searchParams.get("limit")));
    return Response.json(searchParams.has("trades") ? { ...report, trades: wanted } : report);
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
  fireEvent.change(screen.getByLabelText("Комиссия лимита, %"), { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("Вход"), { target: { value: "makerEntry" } });
  await start();
  await screen.findByTestId("backtest-running");
  expect(calls.find((c) => c.method === "POST")!.body).toEqual({
    symbols: ["SOLUSDT", "ETHUSDT"], from: params.from, to: params.to, events: ["impulse5m", "breakout15m", "hint", "ratingTop", "reversal"],
    kTp: 1.5, kSl: 1, horizonBars: 12, feeBps: 4, makerFeeBps: 0, slippageBps: 3, execution: "makerEntry", calibrate: false,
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
  expect((await screen.findByTestId("r-curve")).textContent).toBe("impulse5m breakout15m:breaking");
  expect(screen.getAllByTestId("decile-row")).toHaveLength(1);
  // the form starts from that run
  expect((screen.getByLabelText("Монеты через запятую") as HTMLTextAreaElement).value).toBe("A");
  expect((screen.getByLabelText("Последний день") as HTMLInputElement).value).toBe("2026-11-07");
  expect((screen.getByLabelText("Комиссия стороны, %") as HTMLInputElement).value).toBe("0.05");
  fireEvent.click(screen.getByRole("button", { name: "Импульс" }));
  expect((await screen.findByTestId("r-curve")).textContent).toBe("impulse5m");
  expect(screen.getByRole("heading", { name: "Сделки: 1" })).toBeDefined();
  expect(screen.queryAllByTestId("decile-row")).toHaveLength(0);
  expect(window.location.search).toBe("?run=r1&event=impulse5m");
  fireEvent.click(screen.getByRole("button", { name: "Импульс" }));
  expect(await screen.findByRole("heading", { name: "Сделки: 2" })).toBeDefined();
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

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const rowOf = (runId: string) => screen.getAllByTestId("run-row").find((r) => r.dataset.run === runId)!;

test("opening another run puts its parameters into the form; the trader's own start leaves the form as typed", async () => {
  runs.set("a", result({ runId: "a" }));
  runs.set("b", result({ runId: "b", params: { ...params, symbols: ["BUSDT"], kTp: 2 } }));
  render(<BacktestPage />);
  await screen.findByTestId("backtest-report");
  expect(field("Монеты через запятую").value).toBe("A");
  fireEvent.click(rowOf("b"));
  expect([field("Монеты через запятую").value, field("Тейк, × ATR₅").value]).toEqual(["B", "2"]);
  fireEvent.change(field("Тейк, × ATR₅"), { target: { value: "3" } });
  onStart = () => {
    runs.set("c", result({ runId: "c", status: "running", progress: 0, params: { ...params, symbols: ["BUSDT"], kTp: 3 }, trades: [] }));
    return Response.json({ runId: "c" }, { status: 202 });
  };
  const typed = field("Тейк, × ATR₅");
  await start();
  await screen.findByTestId("backtest-running");
  await waitFor(() => expect(rowOf("c")).toBeDefined());
  expect(field("Тейк, × ATR₅")).toBe(typed);
  expect(typed.value).toBe("3");
});

test("a run that is not in the list any more gives the form its own parameters", async () => {
  runs.set("a", result({ runId: "a" }));
  runs.set("old", result({ runId: "old", params: { ...params, symbols: ["OLDUSDT"] } }));
  window.history.replaceState(null, "", "/backtest?run=old");
  const listed = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) =>
    url === "/api/backtest" ? Promise.resolve(Response.json({ runs: [summary(runs.get("a")!)] })) : listed(url, init)));
  render(<BacktestPage />);
  expect(((await screen.findByLabelText("Монеты через запятую")) as HTMLTextAreaElement).value).toBe("OLD");
});

test("the list learns that a run ended while another one was shown", async () => {
  runs.set("a", result({ runId: "a" }));
  runs.set("b", result({ runId: "b", status: "running", progress: 0.5, trades: [] }));
  window.history.replaceState(null, "", "/backtest?run=a");
  render(<BacktestPage />);
  await screen.findByTestId("backtest-report");
  await waitFor(() => expect(rowOf("b").dataset.status).toBe("running"));
  runs.set("b", result({ runId: "b" }));
  fireEvent.click(rowOf("b"));
  await waitFor(() => expect(rowOf("b").dataset.status).toBe("done"));
});

test("a list that did not load is not an empty one, and is asked for again", async () => {
  runs.set("a", result({ runId: "a" }));
  down = (_, url) => url === "/api/backtest";
  render(<BacktestPage />);
  await screen.findByTestId("backtest-list-failed");
  expect(screen.queryByTestId("backtest-empty")).toBeNull();
  down = () => false;
  await screen.findByTestId("backtest-report", undefined, { timeout: 5000 });
  expect(screen.queryByTestId("backtest-list-failed")).toBeNull();
});

test("a cancel that failed is told while the run goes on, not above its report", async () => {
  runs.set("a", result({ runId: "a", status: "running", progress: 0.5, trades: [] }));
  down = (method) => method === "DELETE";
  render(<BacktestPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Отменить" }));
  expect((await screen.findByTestId("cancel-failed")).textContent).toContain("503");
  await waitFor(() => expect(FakeEventSource.last?.url).toBe("/api/backtest/a/stream"));
  runs.set("a", result({ runId: "a" }));
  FakeEventSource.last!.progress({ runId: "a", status: "done", progress: 1 });
  await screen.findByTestId("backtest-report");
  expect(screen.queryByTestId("cancel-failed")).toBeNull();
});

/** The report of a run with Hints, the rating, a baseline and a grid whose best cell earns only where `good` says so. */
const compared = (good: string[] = []) => {
  const events = ["breakout15m:breaking", "ratingTop", "hint:H12"];
  const line = { ...metrics, n: 300, avgR: -0.4, costR: 0.5, seR: 0.05 };
  return result({
    metrics: {
      [events[0]]: { ...line, baseline: { n: 300, avgR: -0.42, edgeR: 0.02, edgeSeR: 0.03 } },
      [events[1]]: { ...line, baseline: { n: 300, avgR: -0.6, edgeR: 0.2, edgeSeR: 0.03 } },
      [events[2]]: { ...line, baseline: null },
    },
    trades: events.map((event, i) => trade({ event, strength: i === 2 ? null : 70 + i })),
    grid: events.flatMap((event) => GRID.map((cell, i) => (
      { event, ...cell, n: 300, hitRate: 0.5, avgR: i === 7 ? (good.includes(event) ? 0.3 : 0.05) : -0.4, seR: 0.05, baseline: null }))),
  });
};
const cellsOf = (event: string) => [...screen.getAllByTestId("metrics-row").find((r) => r.dataset.event === event)!.children].map((c) => c.textContent);

test("the table compares every event with a random coin, with the errors of both", async () => {
  runs.set("r1", compared());
  render(<BacktestPage />);
  await screen.findByTestId("backtest-report");
  expect(cellsOf("breakout15m:breaking").slice(4, 8)).toEqual(["0.50", "-0.40±0.10", "-0.42", "+0.02±0.06"]);
  expect(cellsOf("hint:H12").slice(4, 8)).toEqual(["0.50", "-0.40±0.10", "—", "—"]);
  const edge = (event: string) => screen.getAllByTestId("metrics-row").find((r) => r.dataset.event === event)!.children[7].className;
  expect(edge("breakout15m:breaking")).toContain("muted"); // smaller than its error
  expect(edge("ratingTop")).toContain("emerald");
  // the trades below are those of the Signals until another event is picked; each score has its own deciles
  const deciles = async () => (await screen.findByTestId("backtest-deciles")).querySelector("h3")!.textContent;
  expect(await deciles()).toBe("По децилям силы Пробоя");
  expect(screen.getByTestId("r-curve").textContent).toBe("breakout15m:breaking");
  expect(screen.getByText(/Сделки подсказок и рейтинга/)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Топ рейтинга" }));
  await waitFor(async () => expect(await deciles()).toBe("Топ рейтинга по децилям SR"));
  const asked = calls.filter((c) => c.url.includes("trades=1")).map((c) => new URL(c.url, "http://localhost").searchParams.getAll("event"));
  expect(asked).toEqual([["breakout15m:breaking"], ["ratingTop"]]);
  // the report counts 300 of them, the server sent one
  expect(screen.getByTestId("backtest-trades-cut").textContent).toContain("Сделок 300, загружены первые 1.");
});

test("the best settings of all events, told as chosen with hindsight; the whole grid of the event that is picked", async () => {
  runs.set("r1", compared());
  render(<BacktestPage />);
  await screen.findByTestId("backtest-report");
  expect(screen.getAllByTestId("best-row")).toHaveLength(3);
  expect(screen.getByTestId("best-verdict").textContent).toContain("Ни одна не даёт прибыли"); // +0.05 with an error of 0.10
  fireEvent.click(screen.getByRole("button", { name: "H12 Аномальный объём" }));
  expect(screen.queryByTestId("backtest-best")).toBeNull();
  const rows = screen.getAllByTestId("grid-row");
  expect(rows).toHaveLength(6);
  // cell 7: taker, 12 candles, SL 0.75, TP 1.5
  const marked = [...screen.getByTestId("backtest-grid").querySelectorAll("td.underline")];
  expect(marked).toEqual([rows[1].children[3]]);
  expect(marked[0].textContent).toBe("+0.05");
  expect((await screen.findByTestId("r-curve")).textContent).toBe("hint:H12");
});

test("a setting that does earn is named, with the advice to check it on another period", async () => {
  runs.set("r1", compared(["ratingTop"]));
  render(<BacktestPage />);
  const verdict = (await screen.findByTestId("best-verdict")).textContent;
  expect(verdict).toContain("Топ рейтинга");
  expect(verdict).toContain("другом периоде");
});

test("a run from before the grid and the baseline opens as it was", async () => {
  runs.set("r1", result({}));
  render(<BacktestPage />);
  await screen.findByTestId("backtest-report");
  expect(screen.queryByText("Случайная монета")).toBeNull();
  expect(screen.queryByTestId("backtest-best")).toBeNull();
  expect(cellsOf("impulse5m").slice(4, 6)).toEqual(["—", "+0.87"]);
});

test("trades that did not load are asked for again; the tables stay", async () => {
  runs.set("r1", result({}));
  down = (_, url) => url.includes("trades=1");
  render(<BacktestPage />);
  expect((await screen.findByTestId("backtest-trades-failed")).textContent).toContain("503");
  expect(screen.getAllByTestId("metrics-row")).toHaveLength(2);
  down = () => false;
  await screen.findByTestId("r-curve", undefined, { timeout: 5000 });
  expect(screen.queryByTestId("backtest-trades-failed")).toBeNull();
});

test("a run of Hints only waits for a choice, and the header tells both fees of a limit entry", async () => {
  runs.set("r1", result({
    params: { ...params, execution: "makerEntry" }, metrics: { "hint:H12": metrics, "hint:H15": metrics }, trades: [trade({ event: "hint:H12" })],
  }));
  render(<BacktestPage />);
  await screen.findByTestId("backtest-pick");
  expect(calls.some((c) => c.url.includes("trades=1"))).toBe(false);
  expect(screen.getByTestId("backtest-report").textContent).toContain("комиссия 0.02% вход и 0.05% выход");
  fireEvent.click(screen.getByRole("button", { name: "H12 Аномальный объём" }));
  expect(await screen.findByRole("heading", { name: "Сделки: 1" })).toBeDefined();
});

const stats = { n: 1000, hitRate: 0.5, avgR: -0.3, seR: 0.01, grossR: 0.01, grossSeR: 0.02 };
const { srWeights: weights, srThresholds: thresholds } = defaultSettings();
const calibration = (passed: boolean): RatingCalibration => ({
  directionMode: "meanReversion", weights: { ...weights, eff: 0, vol: 30 }, current: { directionMode: "momentum", weights },
  modes: (["momentum", "meanReversion"] as const).map((directionMode) => ({ directionMode, current: stats, fitted: stats, grossFitted: stats, random: stats })),
  windows: [{ from: Date.parse("2026-11-01"), to: Date.parse("2026-11-08"), weights, inSampleR: -0.2, outOfSampleR: -0.3 }],
  inSampleR: -0.2, outOfSampleR: -0.3, gainR: 0.05, gainSeR: 0.01,
  scale: [],
  deciles: [{ decile: 1, n: 500, hitRate: 0.48, expectancyR: -0.4, seR: 0.01, grossR: 0, grossSeR: 0.02, from: 0, to: 12.4 }], currentDeciles: [],
  verdict: { monotonic: passed, topPositive: passed, better: true, overfit: !passed }, passed,
});

test("a calibration that failed says why and offers nothing to apply", async () => {
  runs.set("r1", result({ rating: calibration(false) }));
  render(<BacktestPage />);
  const verdict = await screen.findByTestId("calibration-verdict");
  expect(verdict.textContent).toContain("не стоит: успех и средний R не растут от дециля к децилю; верхний дециль не зарабатывает после издержек.");
  expect(verdict.textContent).toContain("0.05 ± 0.02 R");
  expect(screen.getByTestId("calibration-overfit")).toBeDefined();
  expect(screen.getByTestId("calibration-modes").querySelectorAll("tbody tr")).toHaveLength(8);
  expect(screen.getByTestId("calibration-weights").textContent).toContain("01.11–07.11");
  expect(screen.queryByRole("button", { name: /Применить/ })).toBeNull();
});

test("why the top is not better: worse, within the error, or too few days to tell", () => {
  const verdict = { monotonic: true, topPositive: true, better: false, overfit: false };
  expect(calibrationReasons({ verdict, gainR: -0.1, gainSeR: 0.01 })).toEqual([expect.stringContaining("хуже")]);
  expect(calibrationReasons({ verdict, gainR: -0.01, gainSeR: 0.01 })).toEqual([expect.stringContaining("в пределах ошибки")]);
  expect(calibrationReasons({ verdict, gainR: 0.2, gainSeR: null })).toEqual([expect.stringContaining("мало дней")]);
});

test("weights that held are applied only after a second press; then the page says that they are in use", async () => {
  const rating = calibration(true);
  runs.set("r1", result({ rating }));
  onApply = () => Response.json({ error: "Пороги рейтинга с тех пор изменились" }, { status: 409 });
  const posts = () => calls.filter((c) => c.url === "/api/backtest/r1/calibration");
  render(<BacktestPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Применить веса и направление" }));
  fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
  fireEvent.click(screen.getByRole("button", { name: "Применить веса и направление" }));
  expect(posts()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Заменить" }));
  expect((await screen.findByTestId("calibration-error")).textContent).toContain("Пороги");

  onApply = () => {
    const { directionMode } = rating;
    settings = { srWeights: rating.weights, directionMode, srCalibration: { runId: "r1", weights: rating.weights, thresholds, directionMode, feeBps: 4, impulseMode: defaultSettings().impulseMode, deciles: rating.deciles } };
    return Response.json({});
  };
  fireEvent.click(screen.getByRole("button", { name: "Применить веса и направление" }));
  fireEvent.click(screen.getByRole("button", { name: "Заменить" }));
  await screen.findByTestId("calibration-applied");
  expect(posts()).toHaveLength(2);
  expect(posts()[0].method).toBe("POST");
});

test("«Подобрать веса» goes with the rating and the Reversal Setups, and needs 37 days", async () => {
  onStart = () => Response.json({ error: "нет" }, { status: 400 });
  render(<BacktestPage />);
  const box = await screen.findByLabelText<HTMLInputElement>("Подобрать веса рейтинга и оценки E");
  expect(box.checked).toBe(false);
  fireEvent.click(box);
  fireEvent.change(screen.getByLabelText("Первый день"), { target: { value: "2026-11-01" } });
  fireEvent.change(screen.getByLabelText("Последний день"), { target: { value: "2026-12-06" } });
  await start();
  expect(screen.getByTestId("form-problem").textContent).toContain("не меньше 37");
  fireEvent.change(screen.getByLabelText("Последний день"), { target: { value: "2026-12-07" } });
  await start();
  const sent = () => calls.filter((c) => c.method === "POST").at(-1)!.body;
  await waitFor(() => expect(sent()).toMatchObject({ calibrate: true }));
  await screen.findByTestId("backtest-error");
  fireEvent.click(screen.getByLabelText("Топ-5 рейтинга"));
  expect(screen.getByLabelText("Подобрать веса оценки E")).toMatchObject({ checked: true, disabled: false });
  fireEvent.click(screen.getByLabelText("Развороты"));
  expect(box).toMatchObject({ checked: false, disabled: true });
  await start();
  await waitFor(() => expect(sent()).toMatchObject({ calibrate: false }));
});

/** A report of the Reversal Setups: 300 trades of each variant that lose 0.24 R after costs and nothing before them. */
const reversalOf = (over: Partial<ReversalReport> = {}): ReversalReport => {
  const stats = { n: 300, hitRate: 0.73, avgR: -0.24, seR: 0.01, grossR: -0.01, grossSeR: 0.01, baseline: { n: 300, avgR: -0.24, edgeR: 0, edgeSeR: 0.01, grossEdgeR: 0, grossEdgeSeR: 0.01 } };
  const none = { n: 0, hitRate: 0, avgR: 0, seR: null, grossR: 0, grossSeR: null, baseline: null };
  const deciles = [{ decile: 1, n: 90, hitRate: 0.78, expectancyR: -0.3, seR: 0.02, grossR: 0.01, grossSeR: 0.02, from: 0, to: 15.5 }];
  return {
    variants: (["short", "long"] as const).flatMap((side) => [false, true].flatMap((paying) => (["takerTaker", "makerEntry"] as const).flatMap((execution) =>
      (["tp1", "split"] as const).map((exit) => ({ side, paying, execution, exit, stats: paying && side === "long" ? none : stats }))))),
    deciles: { short: deciles, long: deciles }, history: { short: { n: 300, tp1Share: 0.73, expectancyR: -0.18, seR: 0.01 }, long: null }, tp1BelowCosts: { short: 0.56, long: null }, calibration: null, ...over,
  };
};
const ofE = (passed: boolean): NonNullable<ReversalReport["calibration"]> => {
  const stats = { n: 900, hitRate: 0.7, avgR: passed ? 0.1 : -0.2, seR: 0.01, grossR: 0.05, grossSeR: 0.01 };
  const w = DEFAULTS.reversal.weights;
  return {
    weights: { ...w, candle: 40 }, currentWeights: w, inSample: stats, fitted: stats, grossFitted: stats, current: stats, any: stats,
    windows: [{ from: Date.parse("2026-11-01"), to: Date.parse("2026-11-08"), weights: w, inSampleR: 0.1, outOfSampleR: -0.2 }],
    gainR: 0.01, gainSeR: 0.02, inSampleDeciles: [], deciles: [], verdict: { monotonic: passed, positive: passed, better: passed, overfit: false }, passed,
  };
};
const reversalRun = (over: Partial<ReversalReport> = {}) => result({
  reversal: reversalOf(over), metrics: { impulse5m: metrics, "reversal:short": { ...metrics, breakEvenHitRate: 1.02 }, "reversal:long": metrics },
  trades: [trade({}), trade({ event: "reversal:short", side: "short", strength: 72 })],
});

test("the Reversal Setups: every way in and out, the deciles of E, and that nothing earns", async () => {
  runs.set("r1", reversalRun());
  render(<BacktestPage />);
  const section = await screen.findByTestId("reversal-report");
  expect(screen.getByTestId("reversal-verdict").textContent).toBe("Ни один способ входа и выхода не даёт прибыли, которая была бы больше своей ошибки.");
  const rows = (id: string) => [...screen.getByTestId(id).querySelectorAll("tbody tr")].map((r) => r.querySelector("th")!.textContent);
  expect(rows("reversal-variants")).toHaveLength(8);
  expect(rows("reversal-variants")[0]).toBe("Шорт по рынку, весь выход на TP1");
  expect(rows("reversal-variants")[7]).toBe("Лонг лимитом, частями 50/30/20");
  expect(screen.getByTestId("reversal-on-card").textContent).toMatch(/^Шорт: у 56% планов до TP1 ближе, чем стоят издержки.* вход по рынку даёт: шорт -0\.18 ± 0\.02 R\./);
  expect(rows("reversal-paying")).toHaveLength(4); // of the longs no plan pays
  expect(section.querySelectorAll("[data-testid=calibration-deciles]")).toHaveLength(2);
  expect(screen.queryByTestId("reversal-calibration")).toBeNull();
  // a take nearer than the costs can never pay
  expect(screen.getAllByTestId("metrics-row").find((r) => r.dataset.event === "reversal:short")!.textContent).toContain("> 100%");

  // the section goes with its events
  fireEvent.click(screen.getByRole("button", { name: "Импульс" }));
  expect(screen.queryByTestId("reversal-report")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Разворот в шорт" }));
  expect(screen.getByTestId("reversal-report")).toBeDefined();
  await waitFor(() => expect(screen.getByTestId("backtest-deciles").textContent).toContain("Триггеры разворота по децилям E"));
  expect(screen.getAllByTestId("decile-row")).toHaveLength(1);
});

test("few trades prove nothing, and a profit beyond its error is named", async () => {
  const { variants } = reversalOf();
  const few = variants.map((v) => ({ ...v, stats: { ...v.stats, n: 40, avgR: 0.5 } }));
  runs.set("r1", reversalRun({ variants: few }));
  render(<BacktestPage />);
  expect((await screen.findByTestId("reversal-verdict")).textContent).toContain("мало");
  cleanup();
  runs.set("r1", reversalRun({ variants: variants.map((v, i) => (i === 1 ? { ...v, stats: { ...v.stats, avgR: 0.05 } } : v)) }));
  render(<BacktestPage />);
  expect((await screen.findByTestId("reversal-verdict")).textContent).toBe("Прибыль больше своей ошибки: Шорт по рынку, частями 50/30/20. Проверьте это на другом периоде.");
});

test("the weights of E: refused with the reasons, or applied after a second press", async () => {
  runs.set("r1", reversalRun({ calibration: ofE(false) }));
  render(<BacktestPage />);
  expect((await screen.findByTestId("reversal-calibration-verdict")).textContent).toContain(
    "не стоит: успех и средний R не растут от дециля к децилю; сделки с E от 60 не зарабатывают после издержек; результат не лучше, чем с весами прогона: разница в пределах ошибки.",
  );
  expect(screen.queryByRole("button", { name: "Применить веса E" })).toBeNull();
  cleanup();

  const calibration = ofE(true);
  runs.set("r1", reversalRun({ calibration }));
  onApply = () => {
    settings = { reversalWeights: { runId: "r1", weights: calibration.weights, trainedFrom: 1, trainedTo: 2 } };
    return Response.json({});
  };
  render(<BacktestPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Применить веса E" }));
  fireEvent.click(screen.getByRole("button", { name: "Заменить" }));
  expect((await screen.findByTestId("calibration-applied")).textContent).toContain("оценке истощения E");
  expect(calls.filter((c) => c.url.endsWith("/calibration"))).toEqual([{ method: "POST", url: "/api/backtest/r1/calibration", body: { of: "reversal" } }]);
});

test("why the weights of E are not better", () => {
  const verdict = { monotonic: true, positive: true, better: false, overfit: false };
  expect(reversalReasons({ verdict, gainR: -0.1, gainSeR: 0.01 })).toEqual([expect.stringContaining("хуже")]);
  expect(reversalReasons({ verdict, gainR: 0.2, gainSeR: null })).toEqual([expect.stringContaining("мало дней")]);
});
