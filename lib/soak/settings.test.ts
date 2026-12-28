import { expect, test } from "vitest";
import { defaultSettings } from "@/lib/settings/schema";
import type { Settings } from "@/lib/types";
import { settingsToPutBack } from "./settings";

const off = { "1m": false, "5m": true, "15m": false, "1h": false, "4h": false };
const on = { "1m": true, "5m": true, "15m": true, "1h": true, "4h": true };
const before: Partial<Settings> = { fibShow: false, bookShow: true, heatmap: off, htfLevels: "off", vwap: { session: false, bands: true, anchors: [] } };
const set: Partial<Settings> = { fibShow: true, bookShow: true, heatmap: on, htfLevels: "1d", vwap: { session: true, bands: true, anchors: [] } };
const now = (over: Partial<Settings> = {}): Settings => ({ ...defaultSettings(), ...set, ...over });

test("puts back what the run changed and nothing it did not", () => {
  expect(settingsToPutBack(before, set, now())).toEqual({ fibShow: false, heatmap: off, htfLevels: "off", vwap: before.vwap });
});

test("what the trader changed during the run stays, a new VWAP anchor included", () => {
  const anchors = [{ symbol: "BTCUSDT", t: 1 }];
  expect(settingsToPutBack(before, set, now({ htfLevels: "4h", vwap: { session: true, bands: false, anchors } })))
    .toEqual({ fibShow: false, heatmap: off, vwap: { session: false, bands: false, anchors } });
  expect(settingsToPutBack(before, set, now({ ...before, vwap: { session: false, bands: true, anchors } }))).toEqual({});
});
