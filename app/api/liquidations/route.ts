import { connection } from "next/server";
import { symbolSchema } from "@/lib/exchange/symbol";
import { liquidationStore } from "@/lib/server/runtime";

// Liquidations of one symbol by minute and side since the server first ran, up to 7 days (PRD §8). What comes after
// the answer is on `/api/stream` (`liquidations`)
export async function GET(request: Request) {
  await connection();
  const symbol = symbolSchema.safeParse(new URL(request.url).searchParams.get("symbol"));
  if (!symbol.success) return Response.json({ error: "symbol must be upper-case, e.g. BTCUSDT" }, { status: 400 });
  return Response.json({ minutes: liquidationStore().history(symbol.data) });
}
