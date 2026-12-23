// The thread of the backtest (PRD §12.2), so that a run does not hold up the screener. Its messages are those of `session.ts`.
import { parentPort } from "node:worker_threads";
import { BacktestSession, type SessionRequest } from "./session";

const port = parentPort!;
const session = new BacktestSession((message) => port.postMessage(message));
port.on("message", (request: SessionRequest) => session.handle(request));
