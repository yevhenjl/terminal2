import { connection } from "next/server";
import { telegramSender } from "@/lib/server/runtime";
import type { TelegramState } from "@/lib/notify/telegram/state";

const NO_STORE = { "Cache-Control": "no-store" };

// PRD §13.2: what the gear panel shows. Neither the token nor the chat is in the answer
export async function GET() {
  await connection();
  const sender = telegramSender();
  const state: TelegramState = sender ? { configured: true, ...sender.state() } : { configured: false, queued: 0, lastError: null };
  return Response.json(state, { headers: NO_STORE });
}

/** The «Тест» button: answers once Telegram has taken the message or refused it. */
export async function POST() {
  await connection();
  const sender = telegramSender();
  if (!sender) return Response.json({ error: "Telegram не настроен" }, { status: 409 });
  const result = await sender.test("✅ Scalp Terminal: уведомления работают");
  return result.ok ? Response.json({ ok: true }) : Response.json({ error: result.error }, { status: 502 });
}
