import { z } from "zod";
import { ClockSync } from "@/lib/clock/clock-sync";
import { fetchBinance } from "@/lib/exchange/binance/rest";
import type { WsManager } from "@/lib/ws/ws-manager";
import type { WsHealth } from "./health";

const timeResponse = z.object({ serverTime: z.number() });

interface Runtime {
  clock: ClockSync;
  wsManagers: Map<string, WsManager>;
}

// Next.js may load this module more than once (instrumentation vs route handlers): keep the state on globalThis
const KEY = Symbol.for("scalp-terminal.server-runtime");
type WithRuntime = typeof globalThis & { [KEY]?: Runtime };

function runtime(): Runtime {
  const g = globalThis as WithRuntime;
  return (g[KEY] ??= {
    clock: new ClockSync({
      fetchTime: async () => {
        const result = await fetchBinance("/fapi/v1/time", {});
        if (!result.ok) throw new Error(`/fapi/v1/time answered ${result.error.status}`);
        return timeResponse.parse(await result.response.json()).serverTime;
      },
    }),
    wsManagers: new Map(),
  });
}

/** The server's clock offset against Binance; the first call starts the 10 minute sync (PRD §2). */
export function serverClock(): ClockSync {
  const { clock } = runtime();
  clock.start(); // idempotent
  return clock;
}

/** Lets `/api/health` report a server-side WebSocket manager. */
export function registerWsManager(name: string, manager: WsManager): void {
  runtime().wsManagers.set(name, manager);
}

export function wsHealth(): WsHealth[] {
  return [...runtime().wsManagers].flatMap(([name, m]) => m.health().map((h) => ({ name, ...h })));
}
