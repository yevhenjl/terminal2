// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { readLastPanel, writeLastPanel } from "./view-state";

afterEach(() => localStorage.clear());

test("no stored panel reads as none", () => {
  expect(readLastPanel()).toBeNull();
});

test("the last open panel is remembered, and closing forgets it", () => {
  writeLastPanel("settings");
  expect(readLastPanel()).toBe("settings");
  writeLastPanel(null);
  expect(readLastPanel()).toBeNull();
});

test("a stored value that is not a known panel reads as none", () => {
  localStorage.setItem("scalp.view.lastPanel", "bogus");
  expect(readLastPanel()).toBeNull();
});
