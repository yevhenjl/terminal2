import { expect, test } from "vitest";
import { klinesQuery, klinesWeight } from "./klines";

test.each([[1, 1], [99, 1], [100, 2], [499, 2], [500, 5], [1000, 5], [1001, 10], [1500, 10]])(
  "klines limit %i weighs %i",
  (limit, weight) => expect(klinesWeight(limit)).toBe(weight),
);

test("klines query: defaults, coercion and bounds", () => {
  expect(klinesQuery.parse({ symbol: "BTCUSDT", tf: "5m" })).toEqual({ symbol: "BTCUSDT", tf: "5m", limit: 1000 });
  expect(klinesQuery.parse({ symbol: "BTCUSDT", tf: "1h", limit: "500", endTime: "1700000000000" }))
    .toMatchObject({ limit: 500, endTime: 1_700_000_000_000 });
  expect(klinesQuery.safeParse({ symbol: "btc/usdt", tf: "5m" }).success).toBe(false);
  expect(klinesQuery.safeParse({ symbol: "BTCUSDT", tf: "3m" }).success).toBe(false);
  expect(klinesQuery.safeParse({ symbol: "BTCUSDT", tf: "5m", limit: "1501" }).success).toBe(false);
});
