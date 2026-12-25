// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import type { Wall } from "@/lib/book/walls";
import { setBookWalls } from "@/lib/reversal/book-walls";
import { PLAN_OUTCOMES, type ReversalRow } from "@/lib/reversal/events";
import { replan, tradePlan } from "@/lib/reversal/plan";
import { PlanEdits } from "@/lib/reversal/plan-lines";
import { ReversalPanel, type ReversalPanelProps } from "./reversal-panel";

const TRIGGER_AT = 1_797_954_240_000;
/** Short from 105 at ATR₅ 0.6: SL 106.15, TP 103.67 / 102.95 / 102.23. */
const plan = tradePlan({
  side: "short", entry: 105, entryT: TRIGGER_AT, a: { t: 0, price: 99.9 }, b: { t: 1, price: 106 }, atr: 0.6, tickSize: "0.01", spreadBps: 2,
  anchoredVwap: null, sessionVwap: null, poc: null, zones: [], riskUsdt: 10, takerFeeBps: 5,
})!;
const row = (over: Partial<ReversalRow> = {}): ReversalRow => ({
  id: "r1", ts: 1, symbol: "SOLUSDT", state: "exhaustion", e: 78.6, components: { vwap: 1, climax: 0.5, liq: 0 }, reasons: ["+3.1σ от VWAP"], calibrated: false,
  side: "short", a: plan.anchorA, b: plan.anchorB, level: 105.15, oneMinute: "ok", noData: ["oiFunding"], since: 1, tp1At: null, history: null, ...over,
});

const setup = (over: Partial<ReversalPanelProps> = {}) => {
  const props: ReversalPanelProps = { row: row(), ended: null, show: true, onToggle: vi.fn(), edits: new PlanEdits(), depositUsdt: 0, clockOffsetMs: 0, ...over };
  render(<ReversalPanel {...props} />);
  return props;
};
const badge = () => screen.getByTestId("reversal-badge").textContent;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(TRIGGER_AT + 30_000);
});
afterEach(() => {
  cleanup();
  setBookWalls(null);
  vi.useRealTimers();
});

test("the verdict in each state; the plan card only while there is something to wait for", () => {
  const seen = [
    row({ state: "trendAlive", e: 35 }), row(), row({ level: null }), row({ side: "long", oneMinute: "none" }), row({ state: "trigger", plan }),
    row({ state: "cancelled", plan, b: { t: 1, price: 106.2 } }), row({ state: "cancelled" }),
  ].map((r) => {
    setup({ row: r });
    const out = [badge(), screen.queryByTestId("reversal-card") !== null];
    cleanup();
    return out;
  });
  expect(seen).toEqual([
    ["Тренд живE 35против движения не входить", false],
    ["Истощение ростаE 79ждите слом у 105.15", true],
    ["Истощение ростаE 79ждите слом структуры", true],
    ["Истощение паденияE 79нет 1m данных: триггер пока невозможен", true],
    ["Триггер шортаE 79", true],
    ["ОтменаE 79новый экстремум 106.2", false],
    ["ОтменаE 79нет триггера за 30 минут", false],
  ]);
  setup({ row: null });
  expect(screen.queryByTestId("reversal-badge")).toBeNull();
});

test("state and E are shown as they came, whatever the components would add up to", () => {
  setup({ row: row({ state: "trendAlive", e: 12, components: { vwap: 1, ema: 1, climax: 1, flow: 1 } }) });
  expect(badge()).toContain("Тренд живE 12");
});

test("the card: E by component, costs, size and the history line", () => {
  setup({ row: row({ state: "trigger", plan }), depositUsdt: 200 });
  const component = (key: string) => screen.getByTestId("reversal-components").querySelector(`[data-component=${key}]`)!.textContent;
  expect([component("vwap"), component("climax"), component("liq"), component("oiFunding")]).toEqual(["От VWAP100%", "Объём50%", "Ликвидации0%", "OI и fundingнет данных"]);
  expect(screen.getByTestId("plan-rr").textContent).toBe("0.91 / 1.47 / 2.02");
  // 10 / (1.15 + 0.147) coins
  expect(screen.getByTestId("plan-size").textContent).toMatch(/^7\.71 SOL · 810 USDT · риск 10 USDT$/);
  expect(screen.getByTestId("plan-leverage").textContent).toBe("от ×5");
  expect(screen.getByTestId("plan-costs").textContent).toBe("0.14%: комиссии 0.1%, спред 0.02%, проскальз. 0.02%");
  expect(screen.getByTestId("plan-warning").textContent).toBe("не окупает издержки");
  expect(screen.getByTestId("plan-exit").textContent).toContain("50% на TP1 и стоп в 104.85, 30% на TP2, 20% на TP3");
  expect(screen.getByTestId("reversal-history").textContent).toBe("В похожих случаях: нет данных, не откалиброван бэктестом");
});

test("the history line: what the last backtest gave, and what that means", () => {
  const line = (over: Partial<ReversalRow>) => {
    setup({ row: row({ state: "trigger", plan, ...over }) });
    const text = screen.getByTestId("reversal-history").textContent!.replace(/\u00a0/g, " ");
    cleanup();
    return text;
  };
  const history = { n: 5012, tp1Share: 0.731, expectancyR: -0.14, seR: 0.01 };
  expect(line({ history })).toBe("В похожих случаях: TP1 раньше SL в 73% (n = 5 012), ожидание −0,14 ± 0,02 R: на истории такие планы убыточны");
  expect(line({ history: { ...history, seR: 0.1 } })).toContain("−0,14 ± 0,20 R: преимущество не подтверждено");
  expect(line({ history: { ...history, n: 12, seR: null } })).toBe("В похожих случаях: TP1 раньше SL в 73% (n = 12), ожидание −0,14 R: сделок мало, не подтверждено");
  expect(line({ history: { ...history, expectancyR: 0.12 }, calibrated: true })).toContain("ожидание +0,12 ± 0,02 R: бэктест подтвердил прибыль");
});

test("the weight of a component is the one the server works with", () => {
  setup({ weights: { ...DEFAULTS.reversal.weights, vwap: 45 } });
  expect(screen.getByTestId("reversal-components").querySelector("[data-component=vwap]")!.getAttribute("title")).toBe("От VWAP: вес 45");
});

test("a TP1 nearer than the costs: the stop cannot go to break-even at once", () => {
  setup({ row: row({ state: "trigger", plan: replan(plan, { tp: [104.95, 102.95, 102.23] }) }) });
  expect(screen.getByTestId("plan-exit").textContent).toContain("50% на TP1 и стоп в 104.85, когда цена его пройдёт, 30% на TP2");
});

test("after TP1 the card says when, what to close and where the stop is now", () => {
  setup({ row: row({ state: "trigger", plan, tp1At: TRIGGER_AT + 20_000 }) });
  expect(badge()).toBe("Триггер шортаE 79TP1 взят, стоп в безубыток");
  expect(screen.getByTestId("plan-tp1").textContent).toMatch(/^TP1 103\.67 взят в \d\d:\d\d: закрыть 50%, стоп в 104\.85$/);
  expect(screen.getByTestId("plan-exit").textContent).toMatch(/^30% на TP2, 20% на TP3; что осталось к \d\d:\d\d — закрыть$/);
  expect(screen.getByTestId("plan-entry").textContent).toBe("105 · начальный SL 106.15");
  expect(screen.queryByTestId("plan-limit")).toBeNull();
  cleanup();
  setup({ row: row({ state: "trigger", plan }) });
  expect(screen.queryByTestId("plan-tp1")).toBeNull();
});

test("TP1 in the card is the one the server saw, not the one the trader has dragged", () => {
  const { edits } = setup({ row: row({ state: "trigger", plan, tp1At: TRIGGER_AT + 20_000 }) });
  act(() => edits.set("r1", { sl: plan.sl, tp: [103.2, 102.95, 102.23] }));
  expect(screen.getByTestId("plan-tp1").textContent).toContain("TP1 103.67 взят");
});

test("why a plan ended, with and without a new Setup of the coin", () => {
  const texts = PLAN_OUTCOMES.map((outcome) => {
    setup({ row: null, ended: { id: "r0", symbol: "SOLUSDT", ts: TRIGGER_AT, outcome, plan } });
    const { textContent } = screen.getByTestId("reversal-ended");
    cleanup();
    return textContent!.replace(/\d\d:\d\d/, "hh:mm");
  });
  expect(texts).toEqual([
    "План шорта завершён в hh:mm: цена дошла до TP3 102.23",
    "План шорта завершён в hh:mm: после TP1 цена вернулась в безубыток 104.85",
    "План шорта завершён в hh:mm: TP1 не взят за 30 мин — закрыть",
    "План шорта завершён в hh:mm: TP1 взят, но TP3 не достигнут за 2 ч — закрыть остаток",
    "План шорта завершён в hh:mm: нет данных по монете 5 мин, сервер больше не следит за планом",
  ]);
  setup({ row: null, ended: { id: "r0", symbol: "SOLUSDT", ts: TRIGGER_AT, outcome: "timeStop", plan: replan(plan, { tp: [104.95, 102.95, 102.23] }) } });
  expect(screen.getByTestId("reversal-ended").textContent).toContain("за 30 мин цена не прошла TP1 и безубыток 104.85 — закрыть");
  cleanup();
  const { onToggle } = setup({ row: row({ side: "long", state: "trendAlive" }), ended: { id: "r0", symbol: "SOLUSDT", ts: TRIGGER_AT, outcome: "tp3", plan } });
  expect(badge()).toContain("Тренд жив");
  expect(screen.getByTestId("reversal-ended").textContent).toContain("План шорта завершён");
  // without a row there is no badge to hide the grey plan with
  fireEvent.click(screen.getByTestId("reversal-ended"));
  expect(onToggle).toHaveBeenCalledTimes(1);
});

test("«лимитом» goes 3 minutes after the Trigger", () => {
  setup({ row: row({ state: "trigger", plan }) });
  expect(screen.getByTestId("plan-limit").textContent).toMatch(/^105\.15 до \d\d:\d\d · R:R 1\.16 /);
  act(() => { vi.advanceTimersByTime(151_000); });
  expect(screen.queryByTestId("plan-limit")).toBeNull();
});

test("the trader's stop changes the numbers; the button takes it back", () => {
  const { edits } = setup({ row: row({ state: "trigger", plan }) });
  expect(screen.queryByTestId("plan-reset")).toBeNull();
  act(() => edits.set("r1", { sl: 105.5, tp: plan.tp }));
  expect(screen.getByTestId("plan-entry").textContent).toBe("105 · SL 105.5");
  expect(screen.getByTestId("plan-rr").textContent).toBe("1.83 / 2.94 / 4.05");
  expect(screen.queryByTestId("plan-warning")).toBeNull();
  fireEvent.click(screen.getByTestId("plan-reset"));
  expect(screen.getByTestId("plan-entry").textContent).toBe("105 · SL 106.15");
});

test("Walls past the top are context, only while the book of this symbol is shown", () => {
  setup();
  expect(screen.queryByTestId("reversal-walls")).toBeNull();
  const wall = { side: "ask", from: 106.4, to: 106.5, price: 106.45, usdt: 1_240_000, confirmed: true } as Wall;
  act(() => setBookWalls({ symbol: "SOLUSDT", walls: [wall] }));
  expect(screen.getByTestId("reversal-walls").textContent).toBe("Плотности над вершиной: 1.2M у 106.45");
  act(() => setBookWalls({ symbol: "BTCUSDT", walls: [wall] }));
  expect(screen.queryByTestId("reversal-walls")).toBeNull();
});

test("a server that has been away for 3 seconds is told: a cancelled plan would still stand here", () => {
  setup();
  expect(screen.queryByTestId("reversal-offline")).toBeNull();
  act(() => { vi.advanceTimersByTime(3100); });
  expect(screen.getByTestId("reversal-offline")).toBeDefined();
});

test("a click on the verdict hides the card, the verdict stays", () => {
  const { onToggle } = setup();
  fireEvent.click(screen.getByTestId("reversal-badge"));
  expect(onToggle).toHaveBeenCalledTimes(1);
  cleanup();
  setup({ show: false });
  expect(screen.queryByTestId("reversal-card")).toBeNull();
  expect(badge()).toContain("Истощение роста");
});

test("«Проверка» stands in the card of a Trigger until TP1; a plan from an older journal has no 1m candle", () => {
  setup({ row: row({ state: "trigger", plan: { ...plan, atr1m: 0.2 } }) });
  expect(screen.getByTestId("check-noise").textContent).toBe("стоп 5.8 минутной свечи");
  cleanup();
  setup({ row: row({ state: "trigger", plan }) });
  expect(screen.getByTestId("check-noise").getAttribute("data-level")).toBe("warn");
  cleanup();
  setup({ row: row({ state: "trigger", plan, tp1At: TRIGGER_AT + 1000 }) });
  expect(screen.queryByTestId("trade-check")).toBeNull();
});
