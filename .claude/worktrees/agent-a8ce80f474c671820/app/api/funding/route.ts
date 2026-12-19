import { z } from "zod";
import { FundingInfoCache, loadFundingInfo, UpstreamResponseError } from "@/lib/server/funding-info";

const fundingInfo = new FundingInfoCache({ load: loadFundingInfo });
const symbolParam = z.string().regex(/^[A-Z0-9]{2,20}$/);

// Funding interval of one symbol from the cached `fundingInfo` (PRD §2); the rate itself comes from `@markPrice@1s`
export async function GET(request: Request) {
  const symbol = symbolParam.safeParse(new URL(request.url).searchParams.get("symbol"));
  if (!symbol.success) return Response.json({ error: "symbol must be upper-case, e.g. BTCUSDT" }, { status: 400 });
  try {
    return Response.json({ symbol: symbol.data, intervalHours: await fundingInfo.intervalHours(symbol.data) });
  } catch (error) {
    if (error instanceof UpstreamResponseError) return error.response;
    return Response.json({ error: "fundingInfo unavailable" }, { status: 502 });
  }
}
