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
    expect(clock.state()).toEqual({ offsetMs: null, rttMs: null, syncedAt: null, warning: false });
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
    expect(quietLog.warn).toHaveBeenCalledTimes(1); // once per failed sync, not per request
  });

  test("of several requests, the one with the shortest round trip gives the offset", async () => {
    // A slow answer that waited on its way back: its midpoint is off by (600 − 0) / 2 = 300 ms
    const answers = [
      { rtt: 900, delayBack: 600 }, { rtt: 60, delayBack: 0 }, { rtt: 400, delayBack: 400 }, { rtt: 120, delayBack: 0 }, { rtt: 300, delayBack: 300 },
    ];
    let i = 0;
    const fetchTime = async () => {
      const { rtt, delayBack } = answers[i++];
      await vi.advanceTimersByTimeAsync(rtt - delayBack);
      const serverTime = Date.now() + 50;
      await vi.advanceTimersByTimeAsync(delayBack);
      return serverTime;
    };
    const clock = new ClockSync({ fetchTime, log: quietLog });
    await clock.sync();
    expect(i).toBe(5);
    // the 60 ms sample was stamped at its very end, so it reads 50 + 30 = 80: off by half its round trip at most
    // (the 900 ms one would read 50 + 300 − 450 = −100)
    expect(clock.state()).toMatchObject({ offsetMs: 80, rttMs: 60 });
  });

  test("a sample with its own send and receive times is used as given", async () => {
    const clock = new ClockSync({
      fetchTime: async () => ({ exchangeTime: 10_100, sentAt: 10_000, receivedAt: 10_020 }),
      samples: 1,
      log: quietLog,
    });
    await clock.sync();
    expect(clock.state()).toMatchObject({ offsetMs: 90, rttMs: 20, syncedAt: 10_020 });
  });

  test("failed requests within a sync are skipped while one succeeds", async () => {
    let n = 0;
    const clock = new ClockSync({
      fetchTime: async () => { if (n++ % 2 === 0) throw new Error("blip"); return Date.now() + 70; },
      log: quietLog,
    });
    await clock.sync();
    expect(clock.state().offsetMs).toBe(70);
    expect(quietLog.warn).not.toHaveBeenCalled();
  });

  test("a sync asked for while one runs joins it instead of sending more requests", async () => {
    const fetchTime = vi.fn(exchange(25, 40));
    const clock = new ClockSync({ fetchTime, log: quietLog });
    await Promise.all([clock.sync(), clock.sync(), clock.sync()]);
    expect(fetchTime).toHaveBeenCalledTimes(5);
    await clock.sync();
    expect(fetchTime).toHaveBeenCalledTimes(10);
  });

  test("exchangeNow applies the offset", async () => {
    const clock = new ClockSync({ fetchTime: exchange(300), log: quietLog });
    await clock.sync();
    expect(clock.exchangeNow()).toBe(Date.now() + 300);
  });
});
