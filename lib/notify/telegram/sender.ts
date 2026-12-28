import { DEFAULTS } from "@/config/defaults";
import { severityRank } from "@/lib/hints/rules";
import { consoleLogger, type Logger } from "@/lib/log";
import type { Severity } from "@/lib/types";
import type { TelegramState } from "./state";

const CFG = DEFAULTS.notify.telegram;
const MIN_MS = 60_000;

export interface TelegramMessage {
  severity: Severity;
  /** Goes ahead of the others: a Price Alert, which the trader asked for by hand, or what is worth something at once only. Without a `staleMin` it never gets too old. */
  urgent?: boolean;
  /** Not sent after waiting this long; without it `staleMin` of the config, or no limit for an urgent one. */
  staleMin?: number;
  /** The text (Telegram HTML). `lateMin`: whole minutes the message has waited, 0 when it goes out in time. */
  text: (lateMin: number) => string;
}

export type TestResult = { ok: true } | { ok: false; error: string };

interface Item extends TelegramMessage {
  /** Our clock, when it was queued. */
  at: number;
  /** The «Тест» button waits for this one: it is tried once. */
  settle?: (result: TestResult) => void;
}

/** Its turn in the queue: a test, then Price Alerts, then the rest. */
const turnOf = ({ settle, urgent }: Item): number => (settle ? 0 : urgent ? 1 : 2);

type Answer = { kind: "sent" } | { kind: "wait"; sec: number; error: string } | { kind: "retry" | "refused"; error: string };

export interface TelegramSenderOptions {
  token: string;
  chatId: string;
  /** Whether the trader still wants messages, asked before each one: what was queued before the switch went off is dropped. */
  enabled?: () => boolean;
  fetch?: typeof fetch;
  log?: Logger;
}

/**
 * Sends messages to one Telegram chat (PRD §13.2): one at a time, no closer than `rate.minIntervalMs` and no more than
 * `rate.maxPerMin` in any minute, retries included. The queue lives in memory; above `queueMax` the oldest message of the
 * lowest severity goes. A 429 stops everything for `retry_after`, a network or server error is tried again with a growing
 * pause, and a refusal (a wrong token or chat) drops the message: it would be refused again.
 */
export class TelegramSender {
  private queue: Item[] = [];
  private sending: Item | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** When the latest requests left, at most `maxPerMin` of them. */
  private requests: number[] = [];
  /** Nothing leaves before this: a pause Telegram asked for, or the one after a failure. */
  private pausedUntil = 0;
  private failures = 0;
  private lastError: string | null = null;
  private stopped = false;
  private readonly log: Logger;

  constructor(private readonly opts: TelegramSenderOptions) {
    this.log = opts.log ?? consoleLogger;
  }

  send(message: TelegramMessage): void {
    if (this.stopped) return;
    this.insert({ ...message, at: Date.now() }, "last");
    if (this.queue.length > CFG.queueMax) this.dropLeast();
    this.schedule();
  }

  /** The «Тест» button: goes first, and tells whether Telegram took it. */
  test(text: string): Promise<TestResult> {
    const waitMs = this.freeAt() - Date.now();
    if (this.stopped) return Promise.resolve({ ok: false, error: "сервер останавливается" });
    if (waitMs > CFG.testMaxWaitSec * 1000) {
      return Promise.resolve({ ok: false, error: `${this.lastError ?? "лимит сообщений"}, следующая попытка через ${Math.ceil(waitMs / 1000)} с` });
    }
    return new Promise((settle) => {
      this.insert({ severity: "critical", urgent: true, text: () => text, at: Date.now(), settle }, "last");
      this.schedule();
    });
  }

  state(): Omit<TelegramState, "configured"> {
    return { queued: this.queue.length + (this.sending ? 1 : 0), lastError: this.lastError };
  }

  /** What is still queued is lost. */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.failTests("сервер останавливается");
    this.queue = [];
  }

  /** Puts an item among those of its turn: a new one last, one to be tried again first. */
  private insert(item: Item, place: "first" | "last"): void {
    const turn = turnOf(item);
    const next = this.queue.findIndex((i) => (place === "first" ? turnOf(i) >= turn : turnOf(i) > turn));
    this.queue.splice(next < 0 ? this.queue.length : next, 0, item);
  }

  /** The oldest of the least severe; a Price Alert only when nothing else is left. */
  private dropLeast(): void {
    const turn = Math.max(...this.queue.map(turnOf));
    const rest = this.queue.filter((i) => turnOf(i) === turn);
    const least = Math.min(...rest.map((i) => severityRank(i.severity)));
    this.queue.splice(this.queue.indexOf(rest.find((i) => severityRank(i.severity) === least)!), 1);
  }

  /** The tests that wait get their answer now. */
  private failTests(error: string): void {
    for (const item of this.queue) item.settle?.({ ok: false, error });
    this.queue = this.queue.filter((i) => !i.settle);
  }

  /** The first moment the limits allow another request. */
  private freeAt(): number {
    const { minIntervalMs, maxPerMin } = CFG.rate;
    const last = this.requests.at(-1);
    return Math.max(
      this.pausedUntil,
      last === undefined ? 0 : last + minIntervalMs,
      this.requests.length < maxPerMin ? 0 : this.requests[0] + MIN_MS,
    );
  }

  private schedule(): void {
    if (this.stopped || this.sending || this.timer || this.queue.length === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.next();
    }, Math.max(0, this.freeAt() - Date.now()));
  }

  private async next(): Promise<void> {
    const now = Date.now();
    // a Signal of the 5m chart is worth nothing by then; a queue that waited out an outage would only bury the new ones
    this.queue = this.queue.filter((i) => now - i.at < (i.staleMin ?? (i.urgent ? Infinity : CFG.staleMin)) * MIN_MS);
    if (this.opts.enabled?.() === false) this.queue = this.queue.filter((i) => i.settle);
    const item = this.queue.shift();
    if (!item) return;
    this.sending = item;
    this.requests = [...this.requests, now].slice(-CFG.rate.maxPerMin);
    const late = Math.floor((now - item.at) / MIN_MS);
    const answer = await this.post(item.text(late >= CFG.lateFromMin ? late : 0));
    this.sending = null;
    this.settle(item, answer);
    this.schedule();
  }

  private settle(item: Item, answer: Answer): void {
    if (answer.kind === "sent") {
      if (this.failures > 0) this.log.info("telegram: sending again");
      this.failures = 0;
      this.lastError = null;
      item.settle?.({ ok: true });
      return;
    }
    this.lastError = answer.error;
    if (this.failures++ === 0) this.log.warn("telegram: message not sent", { error: answer.error }); // once per outage
    if (answer.kind !== "refused") {
      const { firstSec, maxSec } = CFG.retry;
      const pauseSec = answer.kind === "wait" ? answer.sec : Math.min(firstSec * 2 ** (this.failures - 1), maxSec);
      this.pausedUntil = Date.now() + pauseSec * 1000;
      if (pauseSec > CFG.testMaxWaitSec) this.failTests(answer.error); // pressed while this request was on its way
    }
    if (item.settle) item.settle({ ok: false, error: answer.error });
    else if (answer.kind !== "refused" && !this.stopped) this.insert(item, "first");
  }

  private async post(text: string): Promise<Answer> {
    const { token, chatId } = this.opts;
    try {
      const res = await (this.opts.fetch ?? fetch)(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // no preview: the link leads to the trader's own terminal
        body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } }),
        signal: AbortSignal.timeout(CFG.timeoutSec * 1000),
        cache: "no-store",
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; description?: string; parameters?: { retry_after?: number } } | null;
      if (res.ok && body?.ok) return { kind: "sent" };
      const said = body?.description ?? `ответ ${res.status}`;
      if (res.status === 429) return { kind: "wait", sec: Math.max(1, body?.parameters?.retry_after ?? CFG.retry.firstSec), error: "Telegram просит подождать" };
      if (res.ok || res.status >= 500) return { kind: "retry", error: `Telegram: ${said}` };
      return { kind: "refused", error: refusal(res.status, said) };
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : "";
      // the address holds the token, and an error may quote the address
      return { kind: "retry", error: `Telegram недоступен: ${String(error)}${cause}`.replaceAll(token, "***") };
    }
  }
}

/** Why Telegram does not take the message, in words that say what to do. */
function refusal(status: number, description: string): string {
  if (status === 401 || status === 404) return "Telegram не знает такого бота: проверьте TELEGRAM_BOT_TOKEN";
  if (/chat not found/i.test(description)) return "Чат не найден: напишите боту /start и проверьте TELEGRAM_CHAT_ID";
  if (status === 403) return `Бот не может писать в этот чат: ${description}`;
  return `Telegram отказал: ${description}`;
}
