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
  render(<HintToasts toasts={[h16, h01]} onDismiss={onDismiss} />);
  const [critical, warning] = screen.getAllByTestId("hint-toast");
  expect(critical.textContent).toContain("Данные устарели, не принимайте решений");
  fireEvent.click(warning);
  expect(onDismiss).not.toHaveBeenCalled();
  fireEvent.click(critical);
  expect(onDismiss).toHaveBeenCalledWith(h16.id);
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
