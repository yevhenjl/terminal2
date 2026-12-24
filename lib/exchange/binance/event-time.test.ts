import { expect, test } from "vitest";
import { eventTimeOf } from "./event-time";

test("the event time of a message, the newest one of an array frame, null without one", () => {
  expect(eventTimeOf({ e: "kline", E: 5 })).toBe(5);
  expect(eventTimeOf([{ E: 3 }, { E: 9 }, { E: 4 }])).toBe(9);
  for (const raw of [[], [{}], {}, { E: "5" }, null, "x"]) expect(eventTimeOf(raw)).toBeNull();
});
