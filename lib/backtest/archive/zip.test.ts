import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { unzipSingle } from "./zip";

const real = readFileSync(join(process.cwd(), "fixtures/binance/archive/BTCUSDT-metrics-2026-12-21.zip"));
const END = real.length - 22;
const CENTRAL = real.readUInt32LE(END + 16);

function changed(change: (zip: Buffer) => void): Buffer {
  const copy = Buffer.from(real);
  change(copy);
  return copy;
}

test("the one file of a real ZIP", () => {
  expect(unzipSingle(real).toString("utf8")).toMatch(/^create_time,symbol,/);
});

test("anything else is an error: more files, another size, encryption, not a ZIP", () => {
  expect(() => unzipSingle(changed((z) => z.writeUInt16LE(2, END + 10)))).toThrow("2 files instead of one");
  expect(() => unzipSingle(changed((z) => z.writeUInt32LE(5, CENTRAL + 24)))).toThrow("bytes instead of 5");
  expect(() => unzipSingle(changed((z) => z.writeUInt16LE(1, CENTRAL + 8)))).toThrow("encrypted");
  expect(() => unzipSingle(Buffer.from("<html>not found, but with status 200</html>"))).toThrow("not a ZIP");
});
