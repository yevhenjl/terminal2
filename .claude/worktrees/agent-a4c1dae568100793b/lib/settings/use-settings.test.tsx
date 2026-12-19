// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { defaultSettings } from "./schema";
import { useSettings } from "./use-settings";

const fetchMock = vi.fn();
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

test("loads the settings from the server", async () => {
  fetchMock.mockReturnValueOnce(json({ ...defaultSettings(), defaultTf: "1h", lastSymbol: "ETHUSDT" }));
  const { result } = renderHook(() => useSettings());
  expect(result.current.settings).toBeNull();
  await waitFor(() => expect(result.current.settings?.lastSymbol).toBe("ETHUSDT"));
  expect(result.current.settings?.defaultTf).toBe("1h");
  expect(result.current.loadFailed).toBe(false);
});

test("falls back to the defaults, and says so, when the server cannot be read", async () => {
  fetchMock.mockReturnValueOnce(json({ error: "boom" }, 500));
  const { result } = renderHook(() => useSettings());
  await waitFor(() => expect(result.current.settings).not.toBeNull());
  expect(result.current.settings).toEqual(defaultSettings());
  expect(result.current.loadFailed).toBe(true);
});

test("update shows the new value at once and sends it to the server", async () => {
  fetchMock.mockReturnValueOnce(json(defaultSettings()));
  const { result } = renderHook(() => useSettings());
  await waitFor(() => expect(result.current.settings).not.toBeNull());

  fetchMock.mockReturnValueOnce(json({ ...defaultSettings(), riskUsdt: 25 }));
  act(() => result.current.update({ riskUsdt: 25 }));
  expect(result.current.settings?.riskUsdt).toBe(25);

  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  const [url, init] = fetchMock.mock.calls[1];
  expect(url).toBe("/api/settings");
  expect(init.method).toBe("PUT");
  expect(JSON.parse(init.body)).toEqual({ riskUsdt: 25 });
});

test("updates are sent one after another, in order", async () => {
  fetchMock.mockReturnValueOnce(json(defaultSettings()));
  const { result } = renderHook(() => useSettings());
  await waitFor(() => expect(result.current.settings).not.toBeNull());

  let releaseFirst!: () => void;
  fetchMock.mockReturnValueOnce(new Promise<Response>((r) => {
    releaseFirst = () => r(new Response(JSON.stringify(defaultSettings())));
  }));
  fetchMock.mockReturnValueOnce(json(defaultSettings()));
  act(() => { result.current.update({ riskUsdt: 20 }); result.current.update({ riskUsdt: 30 }); });
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ riskUsdt: 20 });
  releaseFirst();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ riskUsdt: 30 });
});

test("a rejected save puts the old value back and reports the error", async () => {
  fetchMock.mockReturnValueOnce(json(defaultSettings()));
  const { result } = renderHook(() => useSettings());
  await waitFor(() => expect(result.current.settings).not.toBeNull());

  fetchMock.mockReturnValueOnce(json({ error: "invalid settings", issues: ["riskUsdt: too small"] }, 400));
  act(() => result.current.update({ riskUsdt: -5 }));
  await waitFor(() => expect(result.current.saveError).not.toBeNull());
  expect(result.current.settings?.riskUsdt).toBe(10);
});

test("a refused save does not undo a later edit of the same key", async () => {
  fetchMock.mockReturnValueOnce(json(defaultSettings()));
  const { result } = renderHook(() => useSettings());
  await waitFor(() => expect(result.current.settings).not.toBeNull());

  fetchMock.mockReturnValueOnce(json({ error: "invalid settings", issues: ["riskUsdt: no"] }, 400));
  fetchMock.mockReturnValueOnce(json(defaultSettings()));
  act(() => { result.current.update({ riskUsdt: 20 }); result.current.update({ riskUsdt: 30 }); });
  await waitFor(() => expect(result.current.saveError).not.toBeNull());
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  expect(result.current.settings?.riskUsdt).toBe(30);
});
