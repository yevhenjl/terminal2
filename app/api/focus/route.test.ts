import { expect, test, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => {} }));
const report = vi.fn();
vi.mock("@/lib/server/runtime", () => ({ focusStore: () => ({ report }) }));

const { POST } = await import("./route");
const post = (body: unknown) =>
  POST(new Request("http://localhost/api/focus", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));

test("stores the reported Focus and answers 204", async () => {
  const res = await post({ symbols: ["BTCUSDT"], clientId: "page-1" });
  expect(res.status).toBe(204);
  expect(report).toHaveBeenCalledWith({ symbols: ["BTCUSDT"], clientId: "page-1" }, expect.any(Number));
});

test("refuses a malformed body with 400", async () => {
  report.mockClear();
  expect((await post({ symbols: "BTCUSDT" })).status).toBe(400);
  expect((await post("not json")).status).toBe(400);
  expect(report).not.toHaveBeenCalled();
});
