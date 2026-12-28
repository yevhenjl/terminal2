import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DEFAULTS } from "@/config/defaults";
import type { Severity } from "@/lib/types";
import { TelegramSender } from "./sender";

const CFG = DEFAULTS.notify.telegram;
const TOKEN = "123:SECRET";
const log = { info: vi.fn(), warn: vi.fn() };

type Reply = { status: number; body: unknown } | Error;
const OK: Reply = { status: 200, body: { ok: true, result: {} } };

/** A Telegram that answers with `replies` in turn, then takes everything. */
function setup(replies: Reply[] = [], enabled?: () => boolean) {
  const start = Date.now();
  const sent: { at: number; url: string; body: Record<string, unknown> }[] = [];
  const fake = vi.fn(async (url: unknown, init?: RequestInit) => {
    sent.push({ at: Date.now() - start, url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    const reply = replies.shift() ?? OK;
    if (reply instanceof Error) throw reply;
    return Response.json(reply.body, { status: reply.status });
  });
  const sender = new TelegramSender({ token: TOKEN, chatId: "42", fetch: fake as unknown as typeof fetch, log, enabled });
  const send = (name: string, severity: Severity = "critical", urgent = false) =>
    sender.send({ severity, urgent, text: (late) => (late ? `${name} ${late}m` : name) });
  const texts = () => sent.map((s) => String(s.body.text));
  /** The texts without how late they are. */
  const names = () => texts().map((text) => text.replace(/ \d+m$/, ""));
  return { sender, sent, send, texts, names };
}
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  log.info.mockClear();
  log.warn.mockClear();
});
afterEach(() => vi.useRealTimers());

test("a message goes to sendMessage of the bot as HTML, without a link preview", async () => {
  const { send, sent } = setup();
  send("hello");
  await advance(0);
  expect(sent).toEqual([{
    at: 0, url: `https://api.telegram.org/bot${TOKEN}/sendMessage`,
    body: { chat_id: "42", text: "hello", parse_mode: "HTML", link_preview_options: { is_disabled: true } },
  }]);
});

test("at most one message in 3 s and 20 in any minute, in their order", async () => {
  const { send, sent, names } = setup();
  for (let i = 0; i < 45; i++) send(`m${i}`);
  await advance(150_000);
  expect(names()).toEqual(Array.from({ length: 45 }, (_, i) => `m${i}`));
  const at = sent.map((s) => s.at);
  for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(3000);
  for (const from of at) expect(at.filter((t) => t >= from && t < from + 60_000).length).toBeLessThanOrEqual(20);
});

test("a 429 stops the queue for retry_after, then the same message goes again", async () => {
  const { send, sent, texts } = setup([{ status: 429, body: { ok: false, error_code: 429, description: "Too Many Requests: retry after 30", parameters: { retry_after: 30 } } }]);
  send("a");
  send("b");
  await advance(29_999);
  expect(texts()).toEqual(["a"]);
  await advance(5000);
  expect(texts()).toEqual(["a", "a", "b"]);
  expect(sent[1].at).toBe(30_000);
});

test("above 100 waiting messages the oldest info goes first, then the oldest warning", async () => {
  const { sender, send, names } = setup();
  send("first");
  await advance(0); // out; the rest waits for its turn
  send("info 1", "info");
  send("warning 1", "warning");
  send("info 2", "info");
  for (let i = 0; i < CFG.queueMax - 3; i++) send(`c${i}`);
  expect(sender.state().queued).toBe(CFG.queueMax);
  send("c-a");
  send("c-b");
  send("c-c");
  send("info 3", "info"); // the least of them all: it does not push out anything
  expect(sender.state().queued).toBe(CFG.queueMax);
  await advance(CFG.queueMax * 3000);
  expect(names()).toEqual(["first", ...Array.from({ length: CFG.queueMax - 3 }, (_, i) => `c${i}`), "c-a", "c-b", "c-c"]);
});

test("a network or server error is tried again with a growing pause; the token never gets into the log or the state", async () => {
  const failed = new TypeError(`Failed to parse URL from https://api.telegram.org/bot${TOKEN}/sendMessage`);
  const { sender, send, sent } = setup([failed, { status: 502, body: null }, failed]);
  send("a");
  await advance(0);
  expect(sender.state()).toMatchObject({ queued: 1, lastError: expect.stringContaining("Telegram недоступен") });
  expect(JSON.stringify([sender.state(), log.warn.mock.calls])).not.toContain("SECRET");
  await advance(60_000);
  expect(sent.map((s) => s.at)).toEqual([0, 5000, 15_000, 35_000]);
  expect(sender.state()).toEqual({ queued: 0, lastError: null });
  expect(log.warn).toHaveBeenCalledTimes(1); // once per outage
});

test("after an outage: a Signal older than 10 minutes is not sent, a Price Alert is, and says how late it is", async () => {
  const down = () => new TypeError("fetch failed");
  const { send, sent, texts } = setup(Array.from({ length: 14 }, down));
  send("old");
  send("alert", "critical", true);
  await advance(11 * 60_000);
  send("new");
  await advance(3 * 60_000);
  const delivered = texts().slice(14);
  expect(delivered).toEqual([expect.stringMatching(/^alert 1\dm$/), "new"]);
  expect(sent.length).toBe(16);
});

test("a refused message is dropped, the next one goes on", async () => {
  const { sender, send, texts } = setup([{ status: 400, body: { ok: false, description: "Bad Request: chat not found" } }]);
  send("a");
  send("b");
  await advance(0);
  expect(sender.state().lastError).toContain("TELEGRAM_CHAT_ID");
  await advance(3000);
  expect(texts()).toEqual(["a", "b"]);
});

test("a Price Alert goes ahead of waiting Signals, two of them in their order", async () => {
  const { send, texts } = setup();
  send("a");
  await advance(0);
  send("b");
  send("alert 1", "critical", true);
  send("alert 2", "critical", true);
  await advance(10_000);
  expect(texts()).toEqual(["a", "alert 1", "alert 2", "b"]);
});

test("«Тест» goes first, tells the outcome, and is not repeated", async () => {
  const { sender, send, texts } = setup([OK, { status: 401, body: { ok: false, description: "Unauthorized" } }]);
  send("a");
  await advance(0);
  send("b");
  const refused = sender.test("test");
  await advance(3000);
  expect(await refused).toEqual({ ok: false, error: expect.stringContaining("TELEGRAM_BOT_TOKEN") });
  const taken = sender.test("test");
  await advance(3000);
  expect(await taken).toEqual({ ok: true });
  await advance(3000);
  expect(texts()).toEqual(["a", "test", "test", "b"]);
});

test("«Тест» does not wait out a long pause", async () => {
  const { sender, send, texts } = setup([{ status: 429, body: { ok: false, parameters: { retry_after: 40 } } }]);
  send("a");
  await advance(1000);
  expect(await sender.test("test")).toEqual({ ok: false, error: expect.stringContaining("39 с") });
  expect(texts()).toEqual(["a"]);
});

test("a stopped sender sends nothing more", async () => {
  const { sender, send, texts } = setup();
  send("a");
  await advance(0);
  send("b");
  const waiting = sender.test("test");
  sender.stop();
  expect((await waiting).ok).toBe(false);
  send("c");
  await advance(60_000);
  expect(texts()).toEqual(["a"]);
});

test("a full queue drops a Signal, never the Price Alert", async () => {
  const { send, names } = setup();
  send("first");
  await advance(0);
  for (let i = 0; i < CFG.queueMax; i++) send(`c${i}`);
  send("alert", "critical", true);
  await advance(6000);
  expect(names()).toEqual(["first", "alert", "c1"]);
});

test("«Тест» pressed while a request is on its way that fails: answered, not left waiting behind the retries", async () => {
  const wait = { status: 429, body: { ok: false, parameters: { retry_after: 600 } } };
  const paused = setup([wait]);
  paused.send("a", "critical", true);
  vi.advanceTimersToNextTimer(); // the request is out, its answer is not in
  const refused = paused.sender.test("test");
  await advance(0);
  expect(await refused).toEqual({ ok: false, error: "Telegram просит подождать" });

  const failing = setup([new TypeError("fetch failed")]);
  failing.send("a", "critical", true);
  vi.advanceTimersToNextTimer();
  const taken = failing.sender.test("test");
  await advance(5000);
  expect(await taken).toEqual({ ok: true });
  expect(failing.texts()).toEqual(["a", "test"]);
});

test("a message to be tried again keeps its turn: behind the Price Alerts, before the newer ones", async () => {
  const { send, texts } = setup([new TypeError("fetch failed")]);
  send("a");
  await advance(0);
  send("b");
  send("alert 1", "critical", true);
  send("alert 2", "critical", true);
  await advance(20_000);
  expect(texts()).toEqual(["a", "alert 1", "alert 2", "a", "b"]);
});

test("switched off, what is still waiting is dropped, but a test goes", async () => {
  let on = true;
  const { sender, send, texts } = setup([], () => on);
  send("a");
  await advance(0);
  send("b");
  send("alert", "critical", true);
  on = false;
  void sender.test("test");
  await advance(20_000);
  expect(texts()).toEqual(["a", "test"]);
});

test("an urgent message with a lifetime of its own goes ahead of the others and is dropped by it all the same", async () => {
  const fall = { severity: "critical", urgent: true, staleMin: 1 } as const;
  const quick = setup();
  quick.send("hint");
  quick.sender.send({ ...fall, text: () => "fall" });
  await advance(2 * CFG.rate.minIntervalMs);
  expect(quick.names()).toEqual(["fall", "hint"]);
  // the chat is closed for 70 s: an alert waits it out, the fall does not
  const { sender, send, names } = setup([{ status: 429, body: { ok: false, parameters: { retry_after: 70 } } }]);
  send("first");
  await advance(100);
  sender.send({ ...fall, text: () => "fall" });
  send("alert", "critical", true);
  await advance(90_000);
  expect(names()).toEqual(["first", "alert", "first"]);
});

test("a message with a lifetime of its own is dropped by it; the others keep `staleMin`", async () => {
  const { sender, send, names } = setup([{ status: 429, body: { ok: false, parameters: { retry_after: 4 * 60 } } }]);
  sender.send({ severity: "warning", staleMin: CFG.adviceStaleMin, text: () => "advice" });
  send("ordinary");
  await advance(5 * 60_000);
  expect(names()).toEqual(["advice", "ordinary"]); // the advice was tried once, before the pause
});
