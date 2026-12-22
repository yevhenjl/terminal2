import { expect, test, vi } from "vitest";
import { SOUNDS, SoundPlayer, type AudioContextLike } from "./sounds";

function fakeContext(state = "running") {
  const started: number[] = [];
  const peaks: number[] = [];
  const param = () => ({ value: 0, setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn((v: number) => { if (v > 0) peaks.push(v); }) });
  const ctx = {
    currentTime: 10, state, destination: {} as AudioNode,
    resume: vi.fn(() => Promise.resolve()),
    createOscillator: () => {
      const frequency = param();
      return { type: "", frequency, connect: vi.fn(), start: vi.fn(() => started.push(frequency.value)), stop: vi.fn() } as unknown as OscillatorNode;
    },
    createGain: () => ({ gain: param(), connect: vi.fn() }) as unknown as GainNode,
  } satisfies AudioContextLike;
  return { ctx, started, peaks };
}

test("silent until unlocked by a user gesture; the context is created only then", () => {
  const { ctx, started } = fakeContext();
  const create = vi.fn(() => ctx);
  const player = new SoundPlayer(create);
  expect(player.play("long", 0.5)).toBe(false);
  expect(create).not.toHaveBeenCalled();
  player.unlock();
  expect(player.unlocked).toBe(true);
  expect(player.play("long", 0.5)).toBe(true);
  expect(started).toEqual([660, 990]);
  player.unlock();
  expect(create).toHaveBeenCalledTimes(1);
});

test("the sounds differ; volume scales the level and 0 plays nothing", () => {
  const shapes = Object.values(SOUNDS).map((tones) => JSON.stringify(tones.map((t) => t.freq)));
  expect(new Set(shapes).size).toBe(Object.keys(SOUNDS).length);
  const { ctx, started, peaks } = fakeContext();
  const player = new SoundPlayer(() => ctx);
  player.unlock();
  expect(player.play("impulse", 0)).toBe(false);
  player.play("short", 1);
  player.play("short", 0.2);
  expect(started).toEqual([990, 660, 990, 660]);
  expect(peaks[0]).toBeCloseTo(0.5);
  expect(peaks[2]).toBeCloseTo(0.1);
});

test("a suspended context plays nothing and says so; a later gesture resumes it", () => {
  const { ctx, started } = fakeContext("suspended");
  const state = ctx as { state: string };
  const player = new SoundPlayer(() => ctx);
  player.unlock(); // e.g. a key press the browser did not count as a gesture
  expect(ctx.resume).toHaveBeenCalledTimes(1);
  expect(player.unlocked).toBe(false);
  expect(player.play("long", 1)).toBe(false);
  expect(started).toEqual([]);
  state.state = "running";
  expect(player.play("long", 1)).toBe(true);
  state.state = "suspended"; // the browser suspended it again later
  player.unlock();
  expect(ctx.resume).toHaveBeenCalledTimes(3);
});

test("without Web Audio the player stays locked", () => {
  const player = new SoundPlayer(() => null);
  player.unlock();
  expect(player.unlocked).toBe(false);
  expect(player.play("long", 1)).toBe(false);
});
