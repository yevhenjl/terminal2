import { describe, expect, test } from "vitest";
import { fillText } from "./book-primitive";

describe("Wall label (PRD §8)", () => {
  test("carries what the last minute filled at the Wall, nothing when nothing was", () => {
    expect(fillText(120_400)).toBe(" · исп. 120K");
    expect(fillText(0.4)).toBe("");
  });
});
