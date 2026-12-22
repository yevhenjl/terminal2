import type { Settings } from "../types";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What to write at the end of a 24 h run (`bun run soak`) so the trader's settings are as before it: `before` for every
 * key that still holds the value the run `set`. A key changed since is the trader's own choice and stays. `vwap` is
 * one key with three parts, and its anchors are never the run's: they are kept as they are `now`.
 */
export function settingsToPutBack(before: Partial<Settings>, set: Partial<Settings>, now: Settings): Partial<Settings> {
  const patch: Partial<Settings> = {};
  const keep = <K extends keyof Settings>(key: K) => { patch[key] = before[key]; };
  for (const key of Object.keys(set) as (keyof Settings)[]) {
    if (key !== "vwap" && same(now[key], set[key]) && !same(before[key], set[key])) keep(key);
  }
  if (before.vwap && set.vwap) {
    const vwap = { ...now.vwap };
    if (now.vwap.session === set.vwap.session) vwap.session = before.vwap.session;
    if (now.vwap.bands === set.vwap.bands) vwap.bands = before.vwap.bands;
    if (!same(vwap, now.vwap)) patch.vwap = vwap;
  }
  return patch;
}
