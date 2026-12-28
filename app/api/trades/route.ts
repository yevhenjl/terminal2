import { connection } from "next/server";
import { screenerEngine, tradeJournal } from "@/lib/server/runtime";
import { settingsStore } from "@/lib/server/settings-store";
import { TradeError } from "@/lib/trades/journal";
import { openPlans, type OpenPlansResponse } from "@/lib/trades/open-risk";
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

/** The whole journal; `?open=1&symbol=`: only what the plans that go on can still lose, for the plan card. */
export async function GET(request: Request) {
  await connection();
  const params = new URL(request.url).searchParams;
  const journal = tradeJournal();
  const betas = screenerEngine().betas();
  const { riskUsdt, depositUsdt } = settingsStore().get();
  const open = openPlans(journal.open(), betas, riskUsdt);
  const headers = { "Cache-Control": "no-store" };
  if (params.has("open")) return Response.json({ open, beta: betas[params.get("symbol") ?? ""] ?? null } satisfies OpenPlansResponse, { headers });
  const trades = journal.all();
  return Response.json({ trades, summary: summaryOf(trades), open, depositUsdt } satisfies TradesResponse, { headers });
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
