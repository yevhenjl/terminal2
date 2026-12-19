import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ClockSync } from "./clock-sync";

const quietLog = { info: vi.fn(), warn: vi.fn() };
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  quietLog.warn.mockClear();
});
afterEach(() => vi.useRealTimers());

/** An exchange whose clock runs `offset` ms ahead of ours and that answers after `rtt` ms. */
function exchange(offset: number, rtt = 0) {
  return async () => {
    await vi.advanceTimersByTimeAsync(rtt / 2);
    const serverTime = Date.now() + offset;
    await vi.advanceTimersByTimeAsync(rtt / 2);
    return serverTime;
  };
}

describe("ClockSync", () => {
  test("offset is exchange time minus the midpoint of the round trip", async () => {
    const clock = new ClockSync({ fetchTime: exchange(250, 100), log: quietLog });
    await clock.sync();
    expect(clock.state().offsetMs).toBe(250);
  });

  test("offsets above 1 s raise a warning, 1 s itself does not", async () => {
    const clock = new ClockSync({ fetchTime: exchange(1001), log: quietLog });
    await clock.sync();
    expect(clock.state().warning).toBe(true);

    const slow = new ClockSync({ fetchTime: exchange(-1000), log: quietLog });
    await slow.sync();
    expect(slow.state().warning).toBe(false);
    const behind = new ClockSync({ fetchTime: exchange(-1500), log: quietLog });
    await behind.sync();
    expect(behind.state().warning).toBe(true);
  });

  test("nothing is known before the first sync", () => {
    const clock = new ClockSync({ fetchTime: exchange(0), log: quietLog });
    expect(clock.state()).toEqual({ offsetMs: null, syncedAt: null, warning: false });
  });

  test("start syncs at once and then every 10 minutes", async () => {
    let offset = 100;
    const fetchTime = vi.fn(async () => Date.now() + offset);
    const clock = new ClockSync({ fetchTime, log: quietLog });
    clock.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(clock.state().offsetMs).toBe(100);

    offset = 2000;
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(clock.state().offsetMs).toBe(100);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(clock.state().offsetMs).toBe(2000);
    expect(clock.state().warning).toBe(true);
    clock.stop();
  });

  test("a failed sync is logged and keeps the last good offset", async () => {
    let fail = false;
    const clock = new ClockSync({
      fetchTime: async () => { if (fail) throw new Error("down"); return Date.now() + 40; },
      log: quietLog,
    });
    await clock.sync();
    fail = true;
    await clock.sync();
    expect(clock.state().offsetMs).toBe(40);
    expect(quietLog.warn).toHaveBeenCalledTimes(1);
  });

  test("exchangeNow applies the offset", async () => {
    const clock = new ClockSync({ fetchTime: exchange(300), log: quietLog });
    await clock.sync();
    expect(clock.exchangeNow()).toBe(Date.now() + 300);
  });
});
