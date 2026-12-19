import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clampSpeed, Player, resolveSpeed } from "./player";

const entries = [
  { t: 0, id: "a" }, { t: 1000, id: "b" }, { t: 1000, id: "c" }, { t: 5000, id: "d" },
];

function collect(speed: number) {
  const seen: string[] = [];
  const player = new Player(entries, { speed, onMessage: (e) => seen.push(e.id) });
  return { player, seen };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("Player", () => {
  it("replays messages at their recorded offsets at x1", () => {
    const { player, seen } = collect(1);
    player.start();
    vi.advanceTimersByTime(0);
    expect(seen).toEqual(["a"]);
    vi.advanceTimersByTime(999);
    expect(seen).toEqual(["a"]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["a", "b", "c"]);
    vi.advanceTimersByTime(3999);
    expect(seen).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["a", "b", "c", "d"]);
  });

  it("compresses time by the speed factor", () => {
    const { player, seen } = collect(20);
    player.start();
    vi.advanceTimersByTime(249);
    expect(seen).toEqual(["a", "b", "c"]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["a", "b", "c", "d"]);
  });

  it("switches speed mid-replay without replaying or skipping messages", () => {
    const { player, seen } = collect(1);
    player.start();
    vi.advanceTimersByTime(500); // half-way to b at x1
    player.setSpeed(10);
    vi.advanceTimersByTime(50); // 500 recorded ms left to b, now 10x
    expect(seen).toEqual(["a", "b", "c"]);
    vi.advanceTimersByTime(399); // 4000 recorded ms to d at 10x = 400 ms
    expect(seen).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["a", "b", "c", "d"]);
  });

  it("stops delivering after stop()", () => {
    const { player, seen } = collect(1);
    player.start();
    vi.advanceTimersByTime(0);
    player.stop();
    vi.advanceTimersByTime(10_000);
    expect(seen).toEqual(["a"]);
  });

  it("reports when the recording has been played to the end", () => {
    const ended = vi.fn();
    const player = new Player(entries, { speed: 20, onMessage: () => {}, onEnd: ended });
    player.start();
    vi.advanceTimersByTime(249);
    expect(ended).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(ended).toHaveBeenCalledTimes(1);
  });
});

describe("clampSpeed", () => {
  it.each([
    [1, 1], [7, 7], [20, 20], [0, 1], [-3, 1], [100, 20], [Number.NaN, 1], [2.5, 2.5],
  ])("%s -> %s", (input, expected) => expect(clampSpeed(input)).toBe(expected));
});

describe("resolveSpeed", () => {
  it("takes the first candidate that is set, skipping empty ones, and clamps it", () => {
    expect(resolveSpeed(null, "", "5", "9")).toBe(5);
    expect(resolveSpeed("50")).toBe(20);
    expect(resolveSpeed("fast")).toBe(1);
  });

  it("falls back to x1 when nothing is set", () => {
    expect(resolveSpeed()).toBe(1);
    expect(resolveSpeed(undefined, "")).toBe(1);
  });
});
