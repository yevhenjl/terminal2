import { describe, expect, test } from "vitest";
import { historyLabelX } from "./heatmap-primitive";

describe("«история с HH:MM» (PRD §6)", () => {
  test("sits at the start of the history while there is room", () => {
    expect(historyLabelX(300, 70, 1000, 160)).toBe(302);
  });
  test("moves left of the order book strip instead of running under its source switch", () => {
    const x = historyLabelX(830, 70, 1000, 160);
    expect(x + 70).toBeLessThanOrEqual(840);
    // the strip hidden: the whole pane is free
    expect(historyLabelX(830, 70, 1000, 0)).toBe(832);
  });
  test("never leaves the pane on the left", () => {
    expect(historyLabelX(-40, 70, 1000, 160)).toBe(2);
    expect(historyLabelX(50, 70, 200, 160)).toBe(2);
  });
});
