import { readFileSync, writeFileSync } from "node:fs";

/**
 * The committed recording (which has no `!forceOrder@arr`) with the liquidations of
 * `fixtures/binance/force-order-synthetic.json` spliced in: `atMs` into the replay, 100 ms apart. Their trade times are
 * those of the recording's last three 5m candles. Writes the result to `out` and returns it.
 */
export function writeLiquidationsRecording(out: string, atMs: number, source = "fixtures/recording.jsonl"): string {
  const messages = JSON.parse(readFileSync("fixtures/binance/force-order-synthetic.json", "utf8")) as unknown[];
  const lines = messages.map((data, i) => JSON.stringify({ type: "ws", t: atMs + i * 100, stream: "!forceOrder@arr", data }));
  writeFileSync(out, `${readFileSync(source, "utf8").trimEnd()}\n${lines.join("\n")}\n`);
  return out;
}
