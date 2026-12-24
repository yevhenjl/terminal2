"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchTelegramState, sendTelegramTest } from "./client";
import type { TestResult } from "./sender";
import type { TelegramState } from "./state";

/** `unknown`: the server did not answer. */
export type TelegramStatus = TelegramState | "loading" | "unknown";

/** Whether the server can write to Telegram, asked once when the gear panel opens, and its «Тест» button. */
export function useTelegram(): { status: TelegramStatus; test: () => void; testing: boolean; result: TestResult | null } {
  const [status, setStatus] = useState<TelegramStatus>("loading");
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    fetchTelegramState(abort.signal).then(setStatus, () => { if (!abort.signal.aborted) setStatus("unknown"); });
    return () => abort.abort();
  }, []);
  const test = useCallback(() => {
    setTesting(true);
    setResult(null);
    void sendTelegramTest().then((answer) => {
      setResult(answer);
      setTesting(false);
    });
  }, []);
  return { status, test, testing, result };
}
