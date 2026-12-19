/** Minimal structured logger (PRD §15 asks for JSON logs; pino can replace this behind the same shape). */
export interface Logger {
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
}

export const consoleLogger: Logger = {
  info: (message, context) => console.info(JSON.stringify({ level: "info", message, ...context })),
  warn: (message, context) => console.warn(JSON.stringify({ level: "warn", message, ...context })),
};
