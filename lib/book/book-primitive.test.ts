import { describe, expect, test } from "vitest";
import { fillText } from "./book-primitive";
import { pullsText } from "./walls";

describe("Wall label (PRD §8)", () => {
  test("carries what the last minute filled at the Wall, nothing when nothing was", () => {
    expect(fillText(120_400)).toBe(" · исп. 120K");
    expect(fillText(0.4)).toBe("");
  });

  test("counts the pulls in Russian", () => {
    expect([1, 2, 4, 5, 11, 12, 21, 22].map(pullsText)).toEqual(
      ["1 раз", "2 раза", "4 раза", "5 раз", "11 раз", "12 раз", "21 раз", "22 раза"].map((t) => `снимали ${t}`));
  });
});
