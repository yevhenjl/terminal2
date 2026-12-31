// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { makeHint } from "@/lib/hints/rules";
import { HintHistory } from "./hint-history";
import { HintToasts } from "./hint-toasts";

afterEach(cleanup);

const h01 = makeHint({ ruleId: "H01", ts: 1000, symbol: "BTCUSDT", tf: "15m", eventId: "a", payload: { side: "long", level: 100, dist: 0.2 } });
const h16 = makeHint({ ruleId: "H16", ts: 2000, symbol: "BTCUSDT", tf: "5m", payload: { reason: "ws" } });

test("only a critical card takes the pointer: a click dismisses it", () => {
  const onDismiss = vi.fn();
  render(<HintToasts toasts={[h16, h01]} symbol="BTCUSDT" onDismiss={onDismiss} onOpen={vi.fn()} />);
  const [critical, warning] = screen.getAllByTestId("hint-toast");
  expect(critical.textContent).toContain("Данные устарели, не принимайте решений");
  fireEvent.click(warning);
  expect(onDismiss).not.toHaveBeenCalled();
  fireEvent.click(critical);
  expect(onDismiss).toHaveBeenCalledWith(h16.id);
});

test("a pump at a 4h level (H28) of another coin opens it; on its own chart the card lets the pointer through", () => {
  const h28 = makeHint({ ruleId: "H28", ts: 3000, symbol: "SOLUSDT", tf: "5m", eventId: "b", payload: { symbol: "SOLUSDT", level: "PH", tf: "4h", from: 190, to: 190, beyond: 0 } });
  const onOpen = vi.fn();
  const props = { toasts: [h28], onDismiss: vi.fn(), onOpen };
  const { rerender } = render(<HintToasts {...props} symbol="BTCUSDT" />);
  fireEvent.click(screen.getByRole("button", { name: /Памп SOLUSDT дошёл до 4ч PH 190/ }));
  expect(onOpen).toHaveBeenCalledWith("SOLUSDT");
  rerender(<HintToasts {...props} symbol="SOLUSDT" />);
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByTestId("hint-toast").textContent).toContain("Памп SOLUSDT");
});

test("a fall with BTC (H34) opens its coin and says its stop and what such entries gave, the worst one too", () => {
  const h34 = makeHint({ ruleId: "H34", ts: 3000, symbol: "SOLUSDT", tf: "5m", eventId: "f", payload: { symbol: "SOLUSDT", side: "long", pct: -2.6, price: 67.1, take: 68.9, stop: 61.2, coins: 1 } });
  const onOpen = vi.fn();
  render(<HintToasts toasts={[h34]} onDismiss={vi.fn()} onOpen={onOpen} symbol="BTCUSDT" />);
  const card = screen.getByRole("button", { name: /SOLUSDT -2.6% за минуту с BTC: вход сейчас, тейк 68.9, 10 мин/ });
  expect(card.textContent).toContain("Стоп 61.2. На истории в среднем +0.5% после издержек, в плюсе 7 из 10, худший -54% (558 случаев)");
  fireEvent.click(card);
  expect(onOpen).toHaveBeenCalledWith("SOLUSDT");
});

test("the history filters by severity, a click picks a Hint, the switch and Esc work", () => {
  const props = { onToggleHidden: vi.fn(), onSelect: vi.fn(), onClose: vi.fn() };
  render(<HintHistory history={[h16, h01]} hidden={false} {...props} />);
  const rows = () => screen.queryAllByTestId("hint-row").map((r) => r.dataset.rule);
  expect(rows()).toEqual(["H16", "H01"]);
  fireEvent.click(screen.getByTestId("hint-filter-warning"));
  expect(rows()).toEqual(["H01"]);
  fireEvent.click(screen.getByTestId("hint-row"));
  expect(props.onSelect).toHaveBeenCalledWith(h01);
  fireEvent.click(screen.getByTestId("hint-filter-info"));
  expect(screen.getByText("Нет подсказок такой важности")).toBeDefined();
  fireEvent.click(screen.getByRole("checkbox"));
  expect(props.onToggleHidden).toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(props.onClose).toHaveBeenCalled();
});

test("the cards of an Impulse and a confirmed Breakout have a second line with their result on history", () => {
  const h03 = makeHint({ ruleId: "H03", ts: 3000, symbol: "BTCUSDT", tf: "15m", eventId: "b:confirmed", payload: { side: "long", level: 100, rvol: 2, strength: 70 } });
  const h05 = makeHint({ ruleId: "H05", ts: 4000, symbol: "BTCUSDT", tf: "5m", eventId: "i", payload: { side: "long", pct: 6 } });
  const history = { impulse5m: { n: 1200, avgR: -0.15, seR: 0.03, coins: 30, from: 1, to: 2 }, breakout15m: null };
  const props = { toasts: [h05, h03, h01], symbol: "BTCUSDT", onDismiss: vi.fn(), onOpen: vi.fn() };
  const { rerender } = render(<HintToasts {...props} />);
  expect(screen.queryByTestId("signal-history")).toBeNull();
  rerender(<HintToasts {...props} history={history} />);
  const [impulse, breakout, preparing] = screen.getAllByTestId("hint-toast");
  expect(impulse.textContent).toContain("На истории: −0,15 ± 0,06 R");
  expect(breakout.textContent).toContain("На истории: нет данных");
  expect(preparing.textContent).not.toContain("На истории");
});
