import { expect, test } from "vitest";
import { SideAges } from "./side-age";

const MIN = 60_000;
const T0 = 1_800_000_000_000;

test("a side has held since it was first given, and every change starts it anew and is counted for four hours", () => {
  const ages = new SideAges(4);
  expect(ages.step("AUSDT", "long", T0)).toEqual({ sideSince: T0, sideFlips: 0 });
  expect(ages.step("AUSDT", "long", T0 + 30 * MIN)).toEqual({ sideSince: T0, sideFlips: 0 });
  expect(ages.step("AUSDT", "short", T0 + 40 * MIN)).toEqual({ sideSince: T0 + 40 * MIN, sideFlips: 1 });
  expect(ages.step("AUSDT", "long", T0 + 50 * MIN)).toEqual({ sideSince: T0 + 50 * MIN, sideFlips: 2 });
  expect(ages.step("BUSDT", "long", T0 + 50 * MIN).sideFlips).toBe(0);
  // the first change is over four hours old, the second is not
  expect(ages.step("AUSDT", "long", T0 + 285 * MIN)).toEqual({ sideSince: T0 + 50 * MIN, sideFlips: 1 });
});

test("a coin that was not rated for the whole window starts anew", () => {
  const ages = new SideAges(4);
  ages.step("AUSDT", "long", T0);
  ages.prune(T0 + 241 * MIN);
  expect(ages.step("AUSDT", "long", T0 + 241 * MIN).sideSince).toBe(T0 + 241 * MIN);
});
