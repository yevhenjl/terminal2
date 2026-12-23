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

test("metrics: a blank value is null, not 0", () => {
  // WIFUSDT, 2024-06-21, as the archive has it
  const csv = `${METRICS_FORMAT.header}\n2024-06-21 08:10:00,WIFUSDT,59153985.0000000000000000,108538714.2219237000000000,2.37518157,,2.91947098,0.69578500\n`;
  expect(parseArchive(csv, METRICS_FORMAT)[0].row).toEqual({
    t: Date.UTC(2024, 5, 21, 8, 10), oi: 59153985, oiUsdt: 108538714.2219237, topAccountsRatio: 2.37518157,
    topPositionsRatio: null, longShortRatio: 2.91947098, takerRatio: 0.695785,
  });
});
