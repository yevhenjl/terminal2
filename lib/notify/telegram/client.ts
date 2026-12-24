import { telegramState, type TelegramState } from "./state";
import type { TestResult } from "./sender";

const API = "/api/telegram";

export async function fetchTelegramState(signal?: AbortSignal): Promise<TelegramState> {
  const res = await fetch(API, { signal });
  if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
  return telegramState.parse(await res.json());
}

/** The «Тест» button; never rejects. */
export async function sendTelegramTest(): Promise<TestResult> {
  try {
    const res = await fetch(API, { method: "POST" });
    if (res.ok) return { ok: true };
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    return { ok: false, error: body?.error ?? `сервер ответил ${res.status}` };
  } catch {
    return { ok: false, error: "сервер терминала не отвечает" };
  }
}
