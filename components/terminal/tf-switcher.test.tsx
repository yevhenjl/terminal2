// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TfSwitcher } from "./tf-switcher";

const onChange = vi.fn();
const onWindowKey = vi.fn();
beforeEach(() => { vi.clearAllMocks(); window.addEventListener("keydown", onWindowKey); });
afterEach(() => { cleanup(); window.removeEventListener("keydown", onWindowKey); });

const trigger = () => screen.getByTestId("tf-current");
const menu = () => screen.queryByTestId("tf-menu");
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });

test("the button shows the timeframe; the menu lists all of them, marks the current one and picks another", () => {
  render(<TfSwitcher tf="5m" onChange={onChange} />);
  expect(trigger().textContent).toBe("5m");
  expect(menu()).toBeNull();
  fireEvent.click(trigger());
  const items = screen.getAllByRole("menuitemradio");
  expect(items.map((i) => i.dataset.testid)).toEqual(["tf-1m", "tf-5m", "tf-15m", "tf-1h", "tf-4h"]);
  expect(items.filter((i) => i.getAttribute("aria-checked") === "true")).toEqual([screen.getByTestId("tf-5m")]);
  fireEvent.click(screen.getByTestId("tf-4h"));
  expect(onChange).toHaveBeenCalledExactlyOnceWith("4h");
  expect(menu()).toBeNull();
});

test("arrows and Esc stay in the menu, away from the asset list and the panels", () => {
  render(<TfSwitcher tf="4h" onChange={onChange} />);
  fireEvent.click(trigger());
  press("ArrowDown"); // round to the first
  expect(document.activeElement).toBe(screen.getByTestId("tf-1m"));
  press("ArrowUp");
  expect(document.activeElement).toBe(screen.getByTestId("tf-4h"));
  press("Escape");
  expect(menu()).toBeNull();
  expect(document.activeElement).toBe(trigger());
  expect(onWindowKey).not.toHaveBeenCalled();
  press("Escape"); // closed: the key is the page's again
  expect(onWindowKey).toHaveBeenCalledOnce();
});

test("a press outside and a hotkey close the menu, and the hotkey still reaches the page", () => {
  render(<TfSwitcher tf="5m" onChange={onChange} />);
  fireEvent.click(trigger());
  fireEvent.pointerDown(document.body);
  expect(menu()).toBeNull();
  fireEvent.click(trigger());
  press("5");
  expect(menu()).toBeNull();
  expect(onWindowKey).toHaveBeenCalledOnce();
  expect(onChange).not.toHaveBeenCalled();
});
