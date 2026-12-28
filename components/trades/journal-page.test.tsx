// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { openPlans } from "@/lib/trades/open-risk";
import { summaryOf, type JournalTrade } from "@/lib/trades/trade";
import { JournalPage } from "./journal-page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const trade = (over: Partial<JournalTrade> = {}): JournalTrade => ({
  id: "a", symbol: "XUSDT", side: "long", kind: "market", state: "closed", createdTs: 1_798_000_000_000, entry: 100, sl: 99, tp: [102, 102, 102], exit: "single",
  costs: { feeBps: 10, spreadBps: null, slippageBps: 3 }, atr1m: 0.5, filledTs: 1_798_000_000_000, closedTs: 1_798_000_600_000,
  exits: [{ share: 1, price: 102, ts: 1_798_000_600_000, why: "tp" }], seenTo: 0, context: { book: null, server: null }, peers: [], control: { n: 5, gross: 0.5 }, ...over,
});
const serve = (list: JournalTrade[]) => {
  let trades = list;
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "DELETE") {
      trades = trades.filter((t) => !url.endsWith(`id=${t.id}`));
      return new Response(null, { status: 204 });
    }
    return Response.json({ trades, summary: summaryOf(trades), open: openPlans(trades, { XUSDT: 1 }, 10), depositUsdt: 100 });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
};

test("the summary says how few trades there are, the rows how each of them went", async () => {
  serve([
    trade(), trade({ id: "b", side: "short", state: "waiting", kind: "limit", exits: [], closedTs: null, filledTs: null, control: null }),
    trade({ id: "c", exits: [{ share: 1, price: 99, ts: 1, why: "sl" }], control: null, uncertain: true }), trade({ id: "d", state: "missed", exits: [], control: null }),
  ]);
  render(<JournalPage />);
  await waitFor(() => expect(screen.getAllByTestId("journal-row")).toHaveLength(4));
  expect(screen.getByTestId("journal-summary").textContent!.replace(/\s/g, " ")).toContain("Закрыто 2 из 200 нужных: сделок мало, вывода нет");
  const rows = screen.getAllByTestId("journal-row").map((r) => r.textContent!);
  expect(rows[0]).toContain("тейк");
  expect(rows[0]).toContain("+1,65"); // (2 − 0.13) / 1.13
  expect(rows[0]).toContain("+0,50");
  expect(rows[1]).toContain("ждёт лимит");
  expect(rows[2]).toContain("стоп");
  expect(rows[2]).toContain("≈");
  expect(rows[3]).toContain("лимит не исполнен");
});

test("what is lost if every stop is hit; nothing when no plan goes on", async () => {
  const open = { state: "open" as const, exits: [], closedTs: null, control: null };
  serve([trade({ ...open, riskUsdt: 20 }), trade({ ...open, id: "b", riskUsdt: 5 }), trade({ id: "c" })]);
  render(<JournalPage />);
  await waitFor(() => expect(screen.getByTestId("journal-risk").textContent).toBe("Все стопы сразу: −25 USDT, 25% депозита (2 плана, 2 за рост BTC)"));
  expect(screen.getByTestId("journal-risk").getAttribute("data-level")).toBe("bad");
  cleanup();
  serve([trade()]);
  render(<JournalPage />);
  await screen.findByTestId("journal-summary");
  expect(screen.queryByTestId("journal-risk")).toBeNull();
});

test("with 200 trades it gives a verdict, and only beyond the error", async () => {
  const many = (price: (i: number) => number) => Array.from({ length: 200 }, (_, i) => trade({ id: String(i), exits: [{ share: 1, price: price(i), ts: 1, why: "tp" }], control: { n: 5, gross: 0 } }));
  serve(many((i) => (i % 2 ? 102 : 99)));
  render(<JournalPage />);
  await waitFor(() => expect(screen.getByTestId("journal-verdict").textContent).toBe("ваши входы лучше тех же сделок на других монетах"));
  cleanup();
  serve(many((i) => (i % 2 ? 101 : 99)));
  render(<JournalPage />);
  await waitFor(() => expect(screen.getByTestId("journal-verdict").textContent).toBe("разницы с другими монетами больше ошибки нет"));
});

test("a record goes only after a second click; an empty journal says how to begin", async () => {
  const fetcher = serve([trade()]);
  render(<JournalPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Удалить" }));
  expect(fetcher.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Точно удалить" }));
  await waitFor(() => expect(screen.getByTestId("journal-empty").textContent).toContain("Shift+клик"));
});

test("a server that does not answer is not an empty journal", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));
  render(<JournalPage />);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Журнал не загружен"));
  expect(screen.queryByTestId("journal-empty")).toBeNull();
});
