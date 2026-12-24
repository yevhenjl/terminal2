import { z } from "zod";

/** `GET /api/telegram`. The token and the chat never leave the server. */
export const telegramState = z.object({
  /** `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are set. */
  configured: z.boolean(),
  queued: z.number(),
  /** Why the last message was not sent; null once one has been. */
  lastError: z.string().nullable(),
});
export type TelegramState = z.infer<typeof telegramState>;
