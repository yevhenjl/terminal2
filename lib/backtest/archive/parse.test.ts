import { expect, test } from "vitest";
import { klineFormat, METRICS_FORMAT, parseArchive } from "./parse";

const line = (t: number, close = "7213.37") => `${t},7240.80,7240.80,7211,${close},667.323,${t + 59_999},4821422.60428,1311,91.623,662073.28786,0`;
const T = 1577750400000;

test("klines: files before August 2022 have no header", () => {
  const minute = klineFormat("1m");
  const bare = parseArchive(`${line(T)}\n${line(T + 60_000)}\n`, minute);
  expect(bare.map((r) => r.row.t)).toEqual([T, T + 60_000]);
  expect(bare[0].row).toMatchObject({ o: 7240.8, l: 7211, qv: 4821422.60428, trades: 1311, takerBuyQv: 662073.28786, closed: true });
  expect(parseArchive(`${minute.header}\n${line(T)}\n${line(T + 60_000)}\n`, minute)).toEqual(bare);
});

test("rows come out in the order of time, repeated ones once; two different rows of one moment are an error", () => {
  const minute = klineFormat("1m");
  const rows = parseArchive([line(T + 60_000), line(T), line(T)].join("\n"), minute);
  expect(rows.map((r) => r.row.t)).toEqual([T, T + 60_000]);
  expect(() => parseArchive([line(T), line(T, "7212")].join("\n"), minute)).toThrow("a second, different row of 2019-12-31T00:00:00.000Z");
});

test.each([
  ["cut off", line(T).slice(0, 40), "columns instead of 12"],
  ["a blank number", line(T).replace("667.323", ""), "is not a number"],
  ["off the grid", line(T + 1), "not on the 1m grid"],
  ["a close above the high", line(T, "9999"), "impossible prices"],
])("klines: %s is an error with its line", (_name, bad, message) => {
  expect(() => parseArchive(`${line(T - 60_000)}\n${bad}`, klineFormat("1m"))).toThrow(/^line 2/);
  expect(() => parseArchive(bad, klineFormat("1m"))).toThrow(message);
});

test.each([
  ["a blank", "2024-06-21 08:10:00,WIFUSDT,59153985.0000000000000000,108538714.2219237000000000,2.37518157,,2.91947098,0.69578500",
    { oi: 59153985, oiUsdt: 108538714.2219237, topAccountsRatio: 2.37518157, topPositionsRatio: null, longShortRatio: 2.91947098, takerRatio: 0.695785 }],
  ["a zero open interest, as in July 2025", "2025-07-21 16:25:00,BTCUSDT,0E-16,0E-16,,,,1.33937400",
    { oi: null, oiUsdt: null, topAccountsRatio: null, takerRatio: 1.339374 }],
  ["a zero in USDT alone, as in April 2023", "2023-04-10 08:25:00,BTCUSDT,106675.40600000,0E-8,0.8709917495959854,1.1329095706,0.8796825262980374,1.0547486618", { oi: 106675.406, oiUsdt: null }],
  ["a quoted blank, as in 2022", `2022-05-04 00:00:00,BTCUSDT,91902.85500000,3466058084.32541130,"","",3.5360192877476324,""`,
    { oi: 91902.855, topAccountsRatio: null, topPositionsRatio: null, longShortRatio: 3.5360192877476324, takerRatio: null }],
])("metrics: %s is null, not 0 and not an error", (_name, row, expected) => {
  expect(parseArchive(`${METRICS_FORMAT.header}\n${row}\n`, METRICS_FORMAT)[0].row).toMatchObject(expected);
});
