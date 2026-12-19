# 46: Telegram Notifications

**What to build:** Server-side Telegram delivery that works with the tab closed, enabled only when `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are set. Plain fetch to `sendMessage` with HTML parse mode, message format from §13.2 with a link to the terminal at symbol and TF. Rate limit 1 per 3 s and ≤ 20/min, honour `retry_after` on 429, in-memory queue dropping oldest info messages above 100. Separate filters (default critical only and SR ≥ 75). «Тест» button in settings.

PRD: §13.2. Glossary: Notification. Original task: T21b (part).

**Blocked by:** 14 Browser notifications and sound; 28 SR wired through the screener; 30 Tracer: hints engine and signal-derived Hints

**Status:** ready-for-agent

- [ ] Rate limiter and queue overflow unit-tested with a mocked Telegram API
- [ ] Test button sends a message
