import { afterEach, expect, test, vi } from "vitest";
import { consoleLogger } from "./log";

afterEach(() => vi.restoreAllMocks());

test("each JSON line starts with the time, then the level, the message and the context", () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 20, 9, 15, 7));
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  consoleLogger.info("ws: connection lost", { route: "market" });
  consoleLogger.warn("clock: sync failed");
  expect(info).toHaveBeenCalledWith('{"time":"2026-12-20T09:15:07.000Z","level":"info","message":"ws: connection lost","route":"market"}');
  expect(warn).toHaveBeenCalledWith('{"time":"2026-12-20T09:15:07.000Z","level":"warn","message":"clock: sync failed"}');
  vi.useRealTimers();
});
