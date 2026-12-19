import { DEFAULTS } from "@/config/defaults";
import type { WsProtocol } from "@/lib/ws/ws-manager";

const CFG = DEFAULTS.bybit;

/** Bybit V5 public linear stream: `{ op, args, req_id }`, replies `{ success, op, … }`, ping every 20 s. */
export const BYBIT_PROTOCOL: WsProtocol = {
  // Every route is one more connection to the same endpoint: routes only split the topics
  url: (baseUrl) => `${baseUrl.replace(/\/$/, "")}/v5/public/linear`,
  command: (op, args, id) => JSON.stringify({ op, args, req_id: String(id) }),
  subscribeChunk: CFG.subscribeChunk,
  probe: (id) => JSON.stringify({ op: "ping", req_id: String(id) }),
  heartbeatSec: CFG.pingSec,
  reply: (message) => {
    if (typeof message !== "object" || message === null || !("op" in message) || !("success" in message)) return null;
    const { success, req_id: reqId } = message as { success: unknown; req_id?: unknown };
    const id = typeof reqId === "string" && reqId !== "" ? Number(reqId) : NaN;
    return { rejected: success !== true, ...(Number.isInteger(id) && { id }) };
  },
};
