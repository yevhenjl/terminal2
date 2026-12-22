import { connection } from "next/server";
import { z } from "zod";
import { liquidationStore } from "@/lib/server/runtime";

const symbolParam = z.string().regex(/^[A-Z0-9]{2,20}$/);

// Liquidations of one symbol by minute and side since the server first ran, up to 7 days (PRD §8). What comes after
// the answer is on `/api/stream` (`liquidations`)
export async function GET(request: Request) {
  await connection();
  const symbol = symbolParam.safeParse(new URL(request.url).searchParams.get("symbol"));
  if (!symbol.success) return Response.json({ error: "symbol must be upper-case, e.g. BTCUSDT" }, { status: 400 });
  return Response.json({ minutes: liquidationStore().history(symbol.data) });
}
