import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => {} }));

const KEY = Symbol.for("scalp-terminal.server-runtime");
const telegram = vi.fn(async () => Response.json({ ok: true }));

beforeEach(() => {
  delete (globalThis as Record<symbol, unknown>)[KEY];
  telegram.mockClear();
  vi.stubGlobal("fetch", telegram);
  for (const name of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "FIXTURES"]) vi.stubEnv(name, "");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const { GET, POST } = await import("./route");

test("without the token or the chat it is off, and with FIXTURES=1 nothing leaves the process", async () => {
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "123:SECRET");
  expect(await (await GET()).json()).toEqual({ configured: false, queued: 0, lastError: null });
  expect((await POST()).status).toBe(409);
  delete (globalThis as Record<symbol, unknown>)[KEY];
  vi.stubEnv("TELEGRAM_CHAT_ID", "42");
  vi.stubEnv("FIXTURES", "1");
  expect((await POST()).status).toBe(409);
  expect(telegram).not.toHaveBeenCalled();
});

test("«Тест» sends a message and passes on why Telegram refused it; the secrets stay on the server", async () => {
  vi.stubEnv("TELEGRAM_BOT_TOKEN", " 123:SECRET ");
  vi.stubEnv("TELEGRAM_CHAT_ID", "42");
  expect((await POST()).status).toBe(200);
  expect(telegram).toHaveBeenCalledWith("https://api.telegram.org/bot123:SECRET/sendMessage", expect.anything());

  delete (globalThis as Record<symbol, unknown>)[KEY]; // a new process: no 3 s to wait
  telegram.mockResolvedValueOnce(Response.json({ ok: false, description: "Bad Request: chat not found" }, { status: 400 }));
  const refused = await POST();
  expect(refused.status).toBe(502);
  expect(((await refused.json()) as { error: string }).error).toContain("TELEGRAM_CHAT_ID");
  expect(await (await GET()).text()).not.toContain("SECRET");
});
