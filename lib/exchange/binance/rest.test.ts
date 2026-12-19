import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Recorder, serializeRecording } from "@/lib/fixtures/recording";
import { RestLimiter } from "./rate-limiter";
import { fetchBinance } from "./rest";

const fetchMock = vi.fn();
let limiter: RestLimiter;
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  limiter = new RestLimiter();
});
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

test("passes a good response through and records the used weight", async () => {
  fetchMock.mockResolvedValue(new Response("[]", { headers: { "x-mbx-used-weight-1m": "12" } }));
  const result = await fetchBinance("/fapi/v1/klines", { symbol: "BTCUSDT" }, { limiter });
  expect(result.ok).toBe(true);
  expect(limiter.state().usedWeight1m).toBe(12);
  expect(String(fetchMock.mock.calls[0][0])).toContain("/fapi/v1/klines?symbol=BTCUSDT");
});

test("429 pauses further requests and carries Retry-After", async () => {
  fetchMock.mockResolvedValue(new Response("", { status: 429, headers: { "retry-after": "30" } }));
  const first = await fetchBinance("/x", {}, { limiter });
  expect(first.ok).toBe(false);
  if (first.ok) return;
  expect(first.error.status).toBe(429);
  expect(first.error.headers.get("Retry-After")).toBe("30");

  const second = await fetchBinance("/x", {}, { limiter });
  expect(fetchMock).toHaveBeenCalledTimes(1); // short-circuited, nothing sent to Binance
  expect(second.ok === false && second.error.status).toBe(429);
  expect(limiter.state().status).toBe("paused");
});

test("418 stays a 418 (IP ban), stops REST completely and falls back to a 2 minute ban", async () => {
  fetchMock.mockResolvedValue(new Response("", { status: 418 }));
  const result = await fetchBinance("/x", {}, { limiter });
  if (result.ok) throw new Error("expected an error");
  expect(result.error.status).toBe(418);
  expect(result.error.headers.get("Retry-After")).toBe("120");
  expect(limiter.state().status).toBe("banned");

  const next = await fetchBinance("/x", {}, { limiter });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(next.ok === false && next.error.status).toBe(418);
});

test("network failure and upstream 5xx become 502", async () => {
  fetchMock.mockRejectedValueOnce(new Error("down"));
  const down = await fetchBinance("/x", {}, { limiter });
  expect(down.ok === false && down.error.status).toBe(502);
  fetchMock.mockResolvedValueOnce(new Response("", { status: 503 }));
  const bad = await fetchBinance("/x", {}, { limiter });
  expect(bad.ok === false && bad.error.status).toBe(502);
});

test("a request spends its weight; /futures/data/* spends none but counts against its own cap", async () => {
  fetchMock.mockImplementation(() => Promise.resolve(new Response("[]")));
  await fetchBinance("/fapi/v1/klines", {}, { limiter, weight: 5 });
  await fetchBinance("/futures/data/openInterestHist", {}, { limiter });
  const { futuresData } = limiter.state();
  expect(futuresData.used).toBe(1);
  // 5 weight spent: a request for the other 1195 of the 1200 budget still goes at once, one for 1200 has to wait
  let rest = false;
  let full = false;
  void limiter.acquire(1195).then(() => (rest = true));
  await Promise.resolve();
  expect(rest).toBe(true);
  void limiter.acquire(1200).then(() => (full = true));
  await Promise.resolve();
  expect(full).toBe(false);
});

// FIXTURES=1: every Binance REST call is answered from the recording, never from the network
describe("fixtures mode", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rest-fixtures-"));
    const file = join(dir, "recording.jsonl");
    const recorder = new Recorder(() => 42_000);
    recorder.rest("/fapi/v1/exchangeInfo", {}, 200, { symbols: [] });
    writeFileSync(file, serializeRecording(recorder.finish()));
    vi.stubEnv("FIXTURES", "1");
    vi.stubEnv("FIXTURES_FILE", file);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  test("serves the recorded body and the time it was recorded at, without touching the network", async () => {
    const result = await fetchBinance("/fapi/v1/exchangeInfo", {});
    if (!result.ok) throw new Error("expected a recorded response");
    expect(await result.response.json()).toEqual({ symbols: [] });
    expect(result.fetchedAt).toBe(42_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("a request that was never recorded is a 502, not a live call", async () => {
    const result = await fetchBinance("/fapi/v1/openInterest", { symbol: "BTCUSDT" });
    if (result.ok) throw new Error("expected an error");
    expect(result.error.status).toBe(502);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
