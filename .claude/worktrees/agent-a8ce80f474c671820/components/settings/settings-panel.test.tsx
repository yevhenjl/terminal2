// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { defaultSettings } from "@/lib/settings/schema";
import { SettingsPanel } from "./settings-panel";

afterEach(cleanup);

const setup = (over: Partial<Parameters<typeof SettingsPanel>[0]> = {}) => {
  const onChange = vi.fn();
  const onClose = vi.fn();
  render(<SettingsPanel settings={defaultSettings()} saveError={null} onChange={onChange} onClose={onClose} {...over} />);
  return { onChange, onClose };
};

test("shows the current values of the settings", () => {
  setup();
  expect((screen.getByLabelText("Риск на сделку, USDT") as HTMLInputElement).value).toBe("10");
  expect((screen.getByLabelText("Фибоначчи: ориентация") as HTMLSelectElement).value).toBe("extension");
});

test("a changed risk is saved when the field loses focus", () => {
  const { onChange } = setup();
  const input = screen.getByLabelText("Риск на сделку, USDT");
  fireEvent.change(input, { target: { value: "25" } });
  expect(onChange).not.toHaveBeenCalled(); // typing "2" on the way to "25" must not save
  fireEvent.blur(input);
  expect(onChange).toHaveBeenCalledWith({ riskUsdt: 25 });
});

test("a risk that is not a positive number is not saved and the field returns to the stored value", () => {
  const { onChange } = setup();
  const input = screen.getByLabelText("Риск на сделку, USDT") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "-3" } });
  fireEvent.blur(input);
  expect(onChange).not.toHaveBeenCalled();
  expect(input.value).toBe("10");
});

test("choosing an option in a list saves it at once", () => {
  const { onChange } = setup();
  fireEvent.change(screen.getByLabelText("Фибоначчи: ориентация"), { target: { value: "retracement" } });
  expect(onChange).toHaveBeenCalledWith({ fibOrientation: "retracement" });
});

test("Esc and the close button close the panel", () => {
  const { onClose } = setup();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
  expect(onClose).toHaveBeenCalledTimes(2);
});

test("a save error is shown", () => {
  setup({ saveError: "riskUsdt: too small" });
  expect(screen.getByRole("alert").textContent).toContain("riskUsdt: too small");
});
