import type { SessionThread } from "../run";
import { BacktestSession, type SessionReply } from "../session";

/** The backtest's session without a thread, for Vitest, which does not bundle a worker; messages are copied as between threads. */
export function localThread(): SessionThread {
  let onReply: (reply: SessionReply) => void = () => {};
  let onError: (error: Error) => void = () => {};
  let stopped = false;
  const session = new BacktestSession((reply) => {
    const copy = structuredClone(reply);
    setImmediate(() => { if (!stopped) onReply(copy); });
  });
  return {
    post: (request, transfer = []) => {
      const copy = structuredClone(request, { transfer });
      setImmediate(() => {
        try {
          if (!stopped) session.handle(copy);
        } catch (error) {
          onError(error as Error);
        }
      });
    },
    listen: (reply, error) => {
      onReply = reply;
      onError = error;
    },
    stop: () => { stopped = true; },
  };
}
