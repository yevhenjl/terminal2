import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { closeOnSignals, isStopping, onShutdown, shutdown } from "./shutdown";

const SIGNALS = ["SIGINT", "SIGTERM"] as const;
let before: Record<(typeof SIGNALS)[number], NodeJS.SignalsListener[]>;

beforeEach(() => {
  before = { SIGINT: process.listeners("SIGINT"), SIGTERM: process.listeners("SIGTERM") };
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const s of SIGNALS) for (const l of process.listeners(s)) if (!before[s].includes(l)) process.removeListener(s, l);
  Reflect.deleteProperty(globalThis, Symbol.for("scalp-terminal.shutdown"));
});
const added = (s: (typeof SIGNALS)[number]) => process.listeners(s).filter((l) => !before[s].includes(l));

test("closes everything once, also after one of them failed; a forgotten one is left alone", () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const [a, b, gone] = [vi.fn(), vi.fn(), vi.fn()];
  onShutdown(a);
  onShutdown(() => { throw new Error("boom"); });
  onShutdown(b);
  onShutdown(gone)();
  expect(isStopping()).toBe(false);
  shutdown();
  shutdown();
  expect([a, b, gone].map((f) => f.mock.calls.length)).toEqual([1, 1, 0]);
  expect(isStopping()).toBe(true);
});

test("what comes after the stop is closed at once", () => {
  shutdown();
  const late = vi.fn();
  onShutdown(late);
  expect(late).toHaveBeenCalledTimes(1);
});

test("a signal closes everything, and ends the process if a connection is still open 1.5 s later", () => {
  vi.useFakeTimers();
  const exit = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
  const close = vi.fn();
  onShutdown(close);
  closeOnSignals();
  closeOnSignals(); // the instrumentation hook may run twice
  expect(SIGNALS.map((s) => added(s).length)).toEqual([1, 1]);
  added("SIGTERM")[0]("SIGTERM"); // not process.emit: the test runner has listeners of its own
  expect(close).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1499);
  expect(exit).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(exit).toHaveBeenCalledWith(143);
});
