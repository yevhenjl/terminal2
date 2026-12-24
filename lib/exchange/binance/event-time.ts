/**
 * When Binance sent a stream message (`E`, exchange ms); null for a message without it. An `…@arr` frame has one per symbol:
 * the newest of them.
 */
export function eventTimeOf(message: unknown): number | null {
  if (!Array.isArray(message)) {
    const E = typeof message === "object" && message !== null && "E" in message ? message.E : null;
    return typeof E === "number" ? E : null;
  }
  let newest: number | null = null;
  for (const item of message) {
    const E = eventTimeOf(item);
    if (E !== null && (newest === null || E > newest)) newest = E;
  }
  return newest;
}
