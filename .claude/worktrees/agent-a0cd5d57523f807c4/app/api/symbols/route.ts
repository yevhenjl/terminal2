import { connection } from "next/server";
import { getSymbols, getTickers24h } from "@/lib/server/market-data";

// The symbols of the list (exchangeInfo, cached 1 h) plus the 24h numbers (ticker/24hr, cached 30 s), PRD §9.
// `?symbol=` is the chart's tickSize lookup: one symbol, no 24h numbers, no extra Binance weight.
export async function GET(request: Request) {
  await connection();
  const wanted = new URL(request.url).searchParams.get("symbol");

  const symbols = await getSymbols();
  if (!symbols.ok) return symbols.error;
  if (wanted) return Response.json({ symbols: symbols.value.filter((s) => s.symbol === wanted) });

  // The live stream fills in whatever the 24h numbers lack, so their failure must not hide the list
  const tickers = await getTickers24h();
  const listed = new Set(symbols.value.map((s) => s.symbol));
  return Response.json({
    symbols: symbols.value,
    tickers: tickers.ok ? tickers.value.filter((t) => listed.has(t.symbol)) : [],
  });
}
