import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Recorder, serializeRecording } from "./recording";
import { createServerSocket } from "./server-socket";

let dir: string;
beforeEach(() => {
  vi.useFakeTimers();
  dir = mkdtempSync(join(tmpdir(), "server-socket-"));
  let now = 0;
  const recorder = new Recorder(() => now);
  recorder.ws("!miniTicker@arr", [{ s: "BTCUSDT" }]);
  now = 1000;
  recorder.ws("!miniTicker@arr", [{ s: "ETHUSDT" }]);
  recorder.ws("btcusdt@aggTrade", { p: "1" });
  const file = join(dir, "recording.jsonl");
  writeFileSync(file, serializeRecording(recorder.finish()));
  vi.stubEnv("FIXTURES_FILE", file);
  vi.stubEnv("FIXTURES_SPEED", "1");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("feeds the server's WsManager from the recording, in process, with no network", async () => {
  const socket = createServerSocket();
  const messages: unknown[] = [];
  socket.onmessage = (ev) => messages.push(JSON.parse(String(ev.data)));
  socket.send(JSON.stringify({ method: "SUBSCRIBE", params: ["!miniTicker@arr"], id: 1 }));

  await vi.advanceTimersByTimeAsync(0);
  expect(messages).toEqual([{ result: null, id: 1 }, [{ s: "BTCUSDT" }]]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(messages.at(-1)).toEqual([{ s: "ETHUSDT" }]); // and nothing of the unsubscribed aggTrade
  expect(messages).toHaveLength(3);
  socket.close();
  expect(vi.getTimerCount()).toBe(0);
});
