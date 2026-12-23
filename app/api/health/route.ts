import { getHeapSpaceStatistics } from "node:v8";
import { connection } from "next/server";
import { restLimiter } from "@/lib/exchange/binance/rate-limiter";
import { buildHealth } from "@/lib/server/health";
import { focusSymbols, longShortRatios, oiFallback, screenerEngine, serverClock, wsHealth } from "@/lib/server/runtime";

// PRD §15 «Наблюдаемость»: WebSocket status, last message time, used weight, clock offset, memory
export async function GET() {
  await connection(); // always computed per request, never prerendered
  const { rss, heapUsed, heapTotal, external } = process.memoryUsage();
  const newSpace = getHeapSpaceStatistics().find((s) => s.space_name === "new_space")?.space_size ?? 0;
  const health = buildHealth({
    now: Date.now(), ws: wsHealth(), rest: restLimiter.state(), clock: serverClock().state(),
    screener: {
      ...screenerEngine().stats(), focus: focusSymbols(), candidates: screenerEngine().candidates(), oiFallback: oiFallback().state(),
      longShort: longShortRatios().state(),
    },
    memory: { rss, heapUsed, heapTotal, newSpace, external },
  });
  return Response.json(health, { headers: { "Cache-Control": "no-store" } });
}
