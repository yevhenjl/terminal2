// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openDb } from "@/lib/db/open";
import { PlanEdits } from "@/lib/reversal/plan-lines";
import { useCalculator } from "@/lib/reversal/use-calculator";
import { recordOf } from "@/lib/trades/client";
import { TradeJournal } from "@/lib/trades/journal";
import { openPlans } from "@/lib/trades/open-risk";
import { TradeStore } from "@/lib/trades/store";
import type { ReversalPlan } from "@/lib/types";
import { CalculatorCard } from "./calculator-card";

const T = 1_798_000_200_000;
const candles = (step: number, n: number) => Array.from({ length: n }, (_, i) => ({ t: T - (n - i) * step, o: 100, h: 100.2, l: 99.8, c: 100, v: 1, qv: 1, takerBuyQv: 1, trades: 1, closed: true }));
const edits = new PlanEdits();
let calculator: ReturnType<typeof useCalculator>["calculator"];
let journal: TradeJournal;
let now: number;
/** Holds the answer to «Записать» back. */
let gate: Promise<void>;

/** The calculator as `Terminal` keeps it, with a real journal behind the card. */
function Page({ symbol }: { symbol: string }) {
  const { calculator: calc, view } = useCalculator({ symbol, edits, riskUsdt: 10, takerFeeBps: 5, exitMode: "split" });
  useEffect(() => { calculator = calc; }, [calc]);
  const record = (plan: ReversalPlan) => calc.record(async () => { await gate; return journal.create(recordOf(symbol, plan, null)); });
  return view && <CalculatorCard view={view} edits={edits} depositUsdt={200} clockOffsetMs={0} onRetry={() => {}} onClose={() => {}} onRecord={record} />;
}
const total = () => screen.getByTestId("check-total").textContent;
const price = (last: number) => journal.onPrices([{ symbol: "SOLUSDT", last, ts: now }]);

beforeEach(() => {
  now = T;
  gate = Promise.resolve();
  const store = new TradeStore(openDb(":memory:"));
  journal = new TradeJournal({ store: () => store, loadMinutes: async () => [], peers: () => [], context: () => null, now: () => now });
  journal.start();
  price(100);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.startsWith("/api/trades")) return Response.json({ open: openPlans(journal.open(), { SOLUSDT: 1.2 }, 10), beta: 1.2 });
    const tf = new URL(url, "http://x").searchParams.get("tf");
    return tf ? Response.json({ candles: tf === "5m" ? candles(300_000, 300) : candles(60_000, 1440) }) : new Response("{}", { status: 502 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function draw() {
  const page = render(<Page symbol="SOLUSDT" />);
  await act(async () => calculator.start({ symbol: "SOLUSDT", price: 100, t: T, tickSize: "0.01", spreadBps: 2 }));
  await act(async () => calculator.setStop(99));
  await waitFor(() => expect(total()).toBe("только этот план: −10 USDT, 5% депозита"));
  return page;
}
const click = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "Записать" })); });
const other = async ({ rerender }: Awaited<ReturnType<typeof draw>>, then: () => Promise<void> = async () => {}) => {
  await act(async () => rerender(<Page symbol="BTCUSDT" />));
  expect(screen.queryByTestId("calculator-card")).toBeNull();
  await act(then);
  await act(async () => rerender(<Page symbol="SOLUSDT" />));
};

test("a recorded plan is counted once, also after another coin was looked at, and cannot be recorded again", async () => {
  const page = await draw();
  await click();
  await waitFor(() => expect(total()).toBe("все стопы сразу: −10 USDT, 5% депозита (1 план)"));
  await other(page);
  await waitFor(() => expect(total()).toBe("все стопы сразу: −10 USDT, 5% депозита (1 план)"));
  expect(screen.getByTestId("calculator-record").textContent).toContain("Записано, вход по рынку 100");
  expect(screen.queryByRole("button", { name: "Записать" })).toBeNull();
});

test("so is one whose answer came while the other coin was on the chart", async () => {
  let open = () => {};
  gate = new Promise((resolve) => { open = resolve; });
  const page = await draw();
  await click();
  await other(page, async () => open());
  await waitFor(() => expect(total()).toBe("все стопы сразу: −10 USDT, 5% депозита (1 план)"));
  expect(journal.all()).toHaveLength(1);
});

test("the next plan is a new one", async () => {
  await draw();
  await click();
  await act(async () => calculator.start({ symbol: "SOLUSDT", price: 100, t: T, tickSize: "0.01", spreadBps: 2 }));
  await act(async () => calculator.setStop(99));
  await waitFor(() => expect(total()).toBe("все стопы сразу: −20 USDT, 10% депозита (2 плана, 2 за рост BTC)"));
  expect(screen.getByRole("button", { name: "Записать" })).toBeDefined();
});

test("a recorded plan past TP1 goes on, but nothing is at risk", async () => {
  await draw();
  const create = journal.create.bind(journal);
  vi.spyOn(journal, "create").mockImplementation((plan) => { const trade = create(plan); now += 1000; price(trade.tp[0]); return trade; });
  await click();
  await waitFor(() => expect(total()).toBe("под риском планов нет"));
  expect(journal.all()[0]).toMatchObject({ state: "open", exits: [{ why: "tp" }] });
});
