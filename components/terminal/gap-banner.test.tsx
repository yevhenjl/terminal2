// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { GapBanner } from "./gap-banner";

afterEach(cleanup);
const MIN = 60_000;
const at = (h: number, m: number) => new Date(2026, 11, 31, h, m).getTime();

test("tells from when to when there were no prices, for an hour after it", () => {
  const gaps = [{ from: at(4, 45), to: at(5, 15) }];
  const { rerender } = render(<GapBanner gaps={gaps} now={at(5, 20)} />);
  expect(screen.getByTestId("gap-banner").textContent).toContain("Цен не было с 04:45 до 05:15 (30 мин)");
  rerender(<GapBanner gaps={gaps} now={at(6, 16)} />);
  expect(screen.queryByTestId("gap-banner")).toBeNull();
});

test("a short gap is not told of; several are one line; closed, it comes back only with a new one", () => {
  const short = { from: at(4, 0), to: at(4, 0) + MIN };
  const { rerender } = render(<GapBanner gaps={[short]} now={at(4, 2)} />);
  expect(screen.queryByTestId("gap-banner")).toBeNull();
  const two = [{ from: at(4, 45), to: at(5, 15) }, { from: at(5, 16), to: at(5, 31) }];
  rerender(<GapBanner gaps={two} now={at(5, 32)} />);
  expect(screen.getByTestId("gap-banner").textContent).toContain("Цен не было 2 раза с 04:45 до 05:31 (45 мин)");
  fireEvent.click(screen.getByLabelText("Закрыть"));
  expect(screen.queryByTestId("gap-banner")).toBeNull();
  rerender(<GapBanner gaps={[...two, { from: at(5, 32), to: at(5, 49) }]} now={at(5, 50)} />);
  expect(screen.getByTestId("gap-banner").textContent).toContain("с 05:32 до 05:49");
});
