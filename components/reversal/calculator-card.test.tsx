// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { CalculatorState } from "@/lib/reversal/calculator";
import { calculatorRow } from "@/lib/reversal/calculator";
import type { ManualPlan } from "@/lib/reversal/manual";
import { replan, tradePlan } from "@/lib/reversal/plan";
import { PlanEdits } from "@/lib/reversal/plan-lines";
import { CalculatorCard } from "./calculator-card";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const plan = tradePlan({
  side: "short", entry: 105, entryT: 1_797_954_240_000, a: { t: 0, price: 99.9 }, b: { t: 1, price: 106 }, sl: 105.5, atr: 0.6, tickSize: "0.01", spreadBps: 2,
  anchoredVwap: null, sessionVwap: null, poc: null, zones: [], riskUsdt: 10, takerFeeBps: 5,
})!;
const state = (over: Partial<CalculatorState> = {}): CalculatorState => ({
  id: "manual:1", entry: { symbol: "SOLUSDT", price: 105, t: plan.entryT, tickSize: "0.01", spreadBps: 2 }, sl: 105.5,
  market: { candles5m: [], candles1m: [], zones: [] }, ...over,
});
const setup = (s: CalculatorState, result: ManualPlan | null = null) => {
  const props = { edits: new PlanEdits(), depositUsdt: 200, clockOffsetMs: 0, onRetry: vi.fn(), onClose: vi.fn() };
  render(<CalculatorCard view={{ state: s, result, row: result && calculatorRow(s, result) }} {...props} />);
  return props;
};
const step = () => screen.getByTestId("calculator-step").textContent;

test("it says what to do next, or what is missing", () => {
  setup(state({ sl: null, market: "loading" }));
  expect(step()).toBe("Вход 105. Кликните цену стопа: выше входа — шорт, ниже — лонг");
  cleanup();
  setup(state({ market: "loading" }));
  expect(step()).toBe("Считаю тейки…");
  cleanup();
  const { onRetry } = setup(state({ market: "failed" }));
  fireEvent.click(screen.getByTestId("calculator-retry"));
  expect(onRetry).toHaveBeenCalledTimes(1);
  cleanup();
  setup(state());
  expect(step()).toContain("мало 5m истории");
});

test("the numbers of the plan, and where the takes come from", () => {
  const { edits, onClose } = setup(state(), { plan, takes: "leg" });
  expect(screen.getByTestId("calculator-side").textContent).toBe("шорт");
  expect(screen.getByTestId("plan-entry").textContent).toBe("105 · SL 105.5");
  expect(screen.getByTestId("plan-rr").textContent).toBe("1.83 / 2.94 / 4.05");
  expect(screen.getByTestId("plan-leverage").textContent).toBe("от ×9"); // 10 / 0.647 · 105 = 1623 USDT
  expect(screen.queryByTestId("plan-limit")).toBeNull();
  expect(screen.getByTestId("calculator-takes").textContent).toBe("Тейки по колену 99.9 → 106");

  // a dragged stop counts at once, and the button takes it back
  act(() => edits.set("manual:1", { sl: 106, tp: plan.tp }));
  expect(screen.getByTestId("plan-entry").textContent).toBe("105 · SL 106");
  fireEvent.click(screen.getByTestId("plan-reset"));
  expect(screen.getByTestId("plan-entry").textContent).toBe("105 · SL 105.5");
  fireEvent.click(screen.getByTestId("calculator-close"));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("takes in R, and what could not be loaded", () => {
  setup(state({ market: { candles5m: [], candles1m: null, zones: null } }), { plan, takes: "r" });
  expect(screen.getByTestId("calculator-takes").textContent)
    .toBe("Тейки 1R / 2R / 3R, но не дальше сильной зоны: колена против сделки нет. Без VWAP и POC и зон старшего ТФ: данные не загрузились");
});

const TIERS = [{ maxNotional: 50_000, rate: 0.01, maxLeverage: 75 }];
/** A day of 1m candles before the entry, the sharpest one `worst` of the price against a short. */
const day = (worst: number) => Array.from({ length: 1440 }, (_, i) => ({
  t: plan.entryT - (1440 - i) * 60_000, o: 100, h: i === 700 ? 100 * (1 + worst) : 100.1, l: 99.9, c: 100, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed: true,
}));
const levels = () => ["check-noise", "check-margin", "check-costs", "check-tp1"].map((id) => screen.getByTestId(id).getAttribute("data-level"));
const answer = (tiers: unknown, ok = true) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ tiers, open: [], beta: null }), { status: ok ? 200 : 502 })));

test("«Проверка»: rows that follow a dragged stop", async () => {
  answer(TIERS);
  const { edits } = setup(state(), { plan: { ...plan, atr1m: 0.5 }, takes: "leg" });
  expect(screen.getByTestId("check-margin").textContent).toBe("загружаю данные Binance…");
  await act(async () => {});
  // 0.5 to the stop in candles of 0.5; 10 / 0.647 · 105 = 1623 USDT on a deposit of 200; costs 0.147
  expect(screen.getByTestId("check-noise").textContent).toBe("стоп внутри шума: 1.0 минутной свечи, нужно от 3 (106.5)");
  expect(screen.getByTestId("check-margin").textContent).toBe("изолированная: плечо до ×63, нужно от ×9");
  expect(screen.getByTestId("check-costs").textContent).toBe("издержки 29% стопа: при тейке 1:1 нужно 65% удачных");
  // 1.33 to TP1
  expect(screen.getByTestId("check-tp1").textContent).toBe("нужно 35% сделок, случайный вход даёт 27%");
  expect(levels()).toEqual(["bad", "ok", "warn", "ok"]);

  act(() => edits.set("manual:1", { sl: 106.5, tp: plan.tp }));
  expect(screen.getByTestId("check-noise").textContent).toBe("стоп 3.0 минутной свечи");
  expect(screen.getByTestId("check-tp1").textContent).toBe("ближе стопа: нужно 58% сделок, случайный вход даёт 53%");
  expect(levels()).toEqual(["ok", "ok", "ok", "warn"]);

  act(() => edits.set("manual:1", { sl: 106.5, tp: [104.9, plan.tp[1], plan.tp[2]] }));
  expect(screen.getByTestId("check-tp1").textContent).toBe("ближе издержек: не окупит их никогда");
  expect(screen.getByTestId("check-tp1").getAttribute("data-level")).toBe("bad");
});

test("«Проверка»: what is not known is said, never green", async () => {
  answer(null, false);
  setup(state(), { plan: { ...plan, atr1m: null }, takes: "leg" });
  await act(async () => {});
  expect(screen.getByTestId("check-noise").textContent).toBe("нет данных: мало 1m-свечей до входа");
  expect(screen.getByTestId("check-margin").textContent).toBe("нет данных Binance о ликвидации");
  expect(levels()).toEqual(["warn", "warn", "warn", "ok"]);
});

test("«Прыжок»: a coin that had a sharp minute within 24 hours, a calm one, and no candles", async () => {
  let worst: number | null = 0.052;
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const params = new URL(url, "http://x").searchParams;
    if (params.get("tf") !== "1m") return new Response("{}", { status: 502 });
    asked.push(`${params.get("limit")}:${params.get("endTime")}`);
    return worst === null ? new Response("{}", { status: 503 }) : new Response(JSON.stringify({ candles: day(worst) }));
  }));
  const jump = () => screen.getByTestId("check-jump");
  const { edits } = setup(state(), { plan, takes: "leg" });
  expect(jump().textContent).toBe("загружаю свечи…");
  // 10 / 0.647 · 105.5 · 1% = 16.3 USDT more
  await waitFor(() => expect(jump().textContent).toBe("была минута 5.2% против: 1 из 40 стопов хуже на 1% и больше (от 106.56), убыток от 26 USDT вместо 10"));
  expect(jump().getAttribute("data-level")).toBe("bad");
  // the minute of the entry may still be open
  expect(asked).toEqual([`1441:${plan.entryT}`]);
  act(() => edits.set("manual:1", { sl: 108, tp: plan.tp }));
  expect(jump().getAttribute("data-level")).toBe("warn");
  expect(asked).toHaveLength(1);
  cleanup();
  worst = 0.0096;
  setup(state(), { plan, takes: "leg" });
  await waitFor(() => expect(jump().textContent).toBe("за сутки не было минут резче 1% против сделки (до 0.96%)"));
  expect(jump().getAttribute("data-level")).toBe("ok");
  cleanup();
  worst = null;
  setup(state(), { plan, takes: "leg" });
  await waitFor(() => expect(jump().textContent).toBe("нет данных: мало 1m-свечей за сутки до входа"));
  expect(jump().getAttribute("data-level")).toBe("warn");
});

test("«Всего»: this plan with those of the journal, asked for again every 10 seconds; without an answer it says so", async () => {
  let open: unknown[] | null = [{ side: "short", riskUsdt: 30, beta: 1.2 }];
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!url.startsWith("/api/trades")) return new Response("{}", { status: 502 });
    asked.push(url);
    return open ? Response.json({ open, beta: 0.8 }) : new Response("{}", { status: 503 });
  }));
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const total = () => screen.getByTestId("check-total");
    setup(state(), { plan, takes: "leg" });
    expect(total().textContent).toBe("загружаю журнал…");
    await act(async () => {});
    expect(total().textContent).toBe("все стопы сразу: −40 USDT, 20% депозита (2 плана, 2 за падение BTC)");
    expect(total().getAttribute("data-level")).toBe("warn");
    expect(asked).toEqual(["/api/trades?open=1&symbol=SOLUSDT"]);
    const next = () => act(async () => { vi.advanceTimersByTime(10_000); });
    open = [...open, { side: "long", riskUsdt: 10, beta: null }];
    await next();
    expect(total().textContent).toBe("все стопы сразу: −50 USDT, 25% депозита (3 плана, 2 за падение BTC, у 1 связь с BTC неизвестна)");
    expect(total().getAttribute("data-level")).toBe("bad");
    // an old sum is no answer
    open = null;
    await next();
    expect(total().textContent).toBe("нет данных: журнал не загружен");
    expect(total().getAttribute("data-level")).toBe("warn");
    open = [];
    await next();
    expect(total().textContent).toBe("только этот план: −10 USDT, 5% депозита");
    cleanup();
    await next();
    expect(asked).toHaveLength(4);
  } finally {
    vi.useRealTimers();
  }
});

test("«Контекст»: the side of 1d and 4h and the place of the entry, without a judgement; without candles it says so", async () => {
  const HOUR = 3_600_000;
  const candles = (ms: number, up: boolean) => Array.from({ length: 100 }, (_, i) => ({
    t: Math.floor(plan.entryT / ms) * ms - (100 - i) * ms, o: 100, h: 110, l: 90, c: 100, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed: true,
    ...(i === 50 && (up ? { h: 112 } : { l: 88 })), ...(i === 60 && (up ? { h: 114, c: 113 } : { l: 86, c: 87 })),
  }));
  const asked: string[] = [];
  let ok = true;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const params = new URL(url, "http://x").searchParams;
    const tf = params.get("tf");
    if (!tf) return { ok: true, json: async () => ({ tiers: TIERS, open: [], beta: null }) };
    if (tf === "1m") return { ok: true, json: async () => ({ candles: day(0.004) }) };
    asked.push(`${tf}:${params.get("endTime")}`);
    return { ok, status: ok ? 200 : 503, json: async () => ({ candles: candles(tf === "1h" ? HOUR : tf === "4h" ? 4 * HOUR : 24 * HOUR, tf === "4h") }) };
  }));
  setup(state(), { plan, takes: "leg" });
  await waitFor(() => expect(screen.getByTestId("check-context").textContent).toBe("D1 за, 4ч против, вход в premium"));
  expect(asked.sort()).toEqual(["1d", "1h", "4h"].map((tf) => `${tf}:${plan.entryT}`));
  expect(screen.getByTestId("check-context").getAttribute("data-level")).toBeNull();
  cleanup();
  ok = false;
  setup(state(), { plan, takes: "leg" });
  await waitFor(() => expect(screen.getByTestId("check-context").textContent).toBe("нет данных: свечи не загрузились"));
});

test("one take: one number a row, what to do at the end, and the buttons that move it", () => {
  const tp: [number, number, number] = [103.55, 103.55, 103.55];
  const single = { ...replan(plan, { tp }), exit: "single" as const, timeStopBars: 48 };
  setup(state(), { plan: single, takes: "single" });
  expect(screen.getByTestId("plan-rr").textContent).toBe("2.01");
  expect(screen.getByTestId("plan-exit").textContent).toMatch(/^весь объём на TP; без TP и SL к \d\d:\d\d — закрыть$/);
  expect(screen.getByTestId("calculator-takes").textContent).toBe("Один тейк на 2R после издержек. На истории результат тот же, что частями");
  expect(screen.getByTestId("trade-check").textContent).toContain("TPнужно 33% сделок, случайный вход даёт 26%");
  fireEvent.click(screen.getByRole("button", { name: "3R" }));
  expect(screen.getByTestId("plan-rr").textContent).toMatch(/^3\.0[01]$/);
  fireEvent.click(screen.getByRole("button", { name: "1R" }));
  expect(screen.getByTestId("plan-rr").textContent).toMatch(/^1\.0[01]$/);
  expect(screen.queryByTestId("plan-warning")).toBeNull();
});

test("takes in parts have no such buttons", () => {
  setup(state(), { plan, takes: "leg" });
  expect(screen.queryByRole("button", { name: "2R" })).toBeNull();
});

test("«Записать» sends the plan as it is drawn and tells at what price the server entered", async () => {
  const onRecord = vi.fn(async () => ({ kind: "limit", entry: 105.2 }) as never);
  const edits = new PlanEdits();
  const row = calculatorRow(state(), { plan, takes: "leg" });
  const props = { edits, depositUsdt: 200, clockOffsetMs: 0, onRetry: vi.fn(), onClose: vi.fn(), onRecord };
  const { rerender } = render(<CalculatorCard view={{ state: state(), result: { plan, takes: "leg" }, row }} {...props} />);
  act(() => edits.set("manual:1", { sl: 106, tp: plan.tp }));
  fireEvent.click(screen.getByRole("button", { name: "Записать" }));
  await act(async () => {});
  // the calculator keeps the answer
  const done = state({ recorded: { kind: "limit", entry: 105.2 } as never });
  rerender(<CalculatorCard view={{ state: done, result: { plan, takes: "leg" }, row }} {...props} />);
  expect(screen.getByTestId("calculator-record").textContent).toContain("Ждёт лимит 105.2");
  expect(onRecord).toHaveBeenCalledWith(expect.objectContaining({ entry: 105, sl: 106, tp: plan.tp }));
  expect(screen.getByRole("link", { name: "Журнал" }).getAttribute("href")).toBe("/journal");
  expect(screen.queryByRole("button", { name: "Записать" })).toBeNull();
  // the next plan can be recorded again
  const next = state({ id: "manual:2" });
  rerender(<CalculatorCard view={{ state: next, result: { plan, takes: "leg" }, row: calculatorRow(next, { plan, takes: "leg" }) }} {...props} />);
  expect(screen.getByRole("button", { name: "Записать" })).toBeTruthy();
});

test("a refused record says why and can be tried again", async () => {
  const onRecord = vi.fn(async () => { throw new Error("цена уже за стопом"); });
  render(<CalculatorCard view={{ state: state(), result: { plan, takes: "leg" }, row: calculatorRow(state(), { plan, takes: "leg" }) }} edits={new PlanEdits()} depositUsdt={0} clockOffsetMs={0} onRetry={vi.fn()} onClose={vi.fn()} onRecord={onRecord} />);
  fireEvent.click(screen.getByRole("button", { name: "Записать" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Не записано: цена уже за стопом"));
  expect(screen.getByRole("button", { name: "Записать" })).toBeTruthy();
});
