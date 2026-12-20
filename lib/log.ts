/** Minimal structured logger (PRD §15 asks for JSON logs; pino can replace this behind the same shape). */
export interface Logger {
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
}

// `time` first: a long run's log is read against the clock (when did the connections drop?)
const line = (level: string, message: string, context?: Record<string, unknown>) =>
  JSON.stringify({ time: new Date().toISOString(), level, message, ...context });

export const consoleLogger: Logger = {
  info: (message, context) => console.info(line("info", message, context)),
  warn: (message, context) => console.warn(line("warn", message, context)),
};
