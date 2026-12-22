// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { readHintsRaised, readLastPanel, writeHintsRaised, writeLastPanel } from "./view-state";

afterEach(() => { localStorage.clear(); sessionStorage.clear(); });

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

test("when the page's Hints last came survives a reload; anything malformed is dropped", () => {
  const raised = [{ key: "H21|BTCUSDT|", level: "1d:high:1", at: 5 }];
  expect(readHintsRaised()).toEqual([]);
  writeHintsRaised(raised);
  expect(readHintsRaised()).toEqual(raised);
  sessionStorage.setItem("scalp.view.hintsRaised", JSON.stringify([null, { key: 1 }, ...raised]));
  expect(readHintsRaised()).toEqual(raised);
  sessionStorage.setItem("scalp.view.hintsRaised", "{");
  expect(readHintsRaised()).toEqual([]);
});
