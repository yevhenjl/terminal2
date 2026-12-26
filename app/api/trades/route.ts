import { connection } from "next/server";
import { tradeJournal } from "@/lib/server/runtime";
import { TradeError } from "@/lib/trades/journal";
import { newTrade, summaryOf, type TradesResponse } from "@/lib/trades/trade";

// «Журнал»: plans of the manual calculator that the trader recorded. Nothing is sent to an exchange

function answer(run: () => Response): Response {
  try {
    return run();
  } catch (error) {
    if (error instanceof TradeError) return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
}

export async function GET() {
  await connection();
  const trades = tradeJournal().all();
  return Response.json({ trades, summary: summaryOf(trades) } satisfies TradesResponse, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  await connection();
  const body = newTrade.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return Response.json({ error: "invalid trade", issues: body.error.issues }, { status: 400 });
  return answer(() => Response.json({ trade: tradeJournal().create(body.data) }, { status: 201 }));
}

/** `DELETE /api/trades?id=`. */
export async function DELETE(request: Request) {
  await connection();
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return Response.json({ error: "id is required" }, { status: 400 });
  return answer(() => {
    tradeJournal().remove(id);
    return new Response(null, { status: 204 });
  });
}
