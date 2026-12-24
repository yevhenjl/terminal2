import { describe, expect, test } from "vitest";
import { fillText, wallLabel } from "./book-primitive";
import { pullsText } from "./walls";

describe("Wall label (PRD §8)", () => {
  test("carries what the last minute filled at the Wall, nothing when nothing was", () => {
    expect(fillText(120_400)).toBe(" · исп. 120K");
    expect(fillText(0.4)).toBe("");
  });

  test("from the third pull of its level says so, in the colour of «снята»", () => {
    const wall = { side: "ask" as const, usdt: 1_200_000, confirmed: true, pulls: 2 };
    expect(wallLabel(wall)).toEqual({ text: "1.2M", color: "#ff3d5a" });
    expect(wallLabel({ ...wall, confirmed: false, pulls: 3 })).toEqual({ text: "1.2M новая · снимали ×3", color: "#ffb74d" });
  });

  test("counts the pulls in Russian", () => {
    expect([1, 2, 4, 5, 11, 12, 21, 22].map(pullsText)).toEqual(
      ["1 раз", "2 раза", "4 раза", "5 раз", "11 раз", "12 раз", "21 раз", "22 раза"].map((t) => `снимали ${t}`));
  });
});
