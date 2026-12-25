import { symbolSchema } from "@/lib/exchange/symbol";
import { loadMarginTiers, MarginTiersCache } from "@/lib/server/margin-tiers";

const cache = new MarginTiersCache({ load: loadMarginTiers });

// Maintenance margin and leverage of one symbol by position size, for «Проверка» of a plan
export async function GET(request: Request) {
  const symbol = symbolSchema.safeParse(new URL(request.url).searchParams.get("symbol"));
  if (!symbol.success) return Response.json({ error: "symbol must be upper-case, e.g. BTCUSDT" }, { status: 400 });
  try {
    return Response.json({ symbol: symbol.data, tiers: await cache.of(symbol.data) });
  } catch {
    return Response.json({ error: "margin tiers unavailable" }, { status: 502 });
  }
}
