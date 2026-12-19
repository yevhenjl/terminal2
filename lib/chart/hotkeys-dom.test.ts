// @vitest-environment jsdom
import { expect, test } from "vitest";
import { isEditableTarget } from "./hotkeys";

test("a checkbox or slider does not swallow hotkeys; a text field does", () => {
  const input = (type: string) => Object.assign(document.createElement("input"), { type });
  expect(isEditableTarget(input("text"))).toBe(true);
  expect(isEditableTarget(input("number"))).toBe(true);
  expect(isEditableTarget(input("checkbox"))).toBe(false);
  expect(isEditableTarget(input("range"))).toBe(false);
  expect(isEditableTarget(document.createElement("select"))).toBe(true);
  expect(isEditableTarget(document.createElement("div"))).toBe(false);
});
