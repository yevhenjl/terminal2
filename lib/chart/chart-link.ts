import { symbolSchema } from "@/lib/exchange/symbol";
import type { TF } from "@/lib/types";

/** The chart a link opens: a Telegram message leads to its coin and timeframe (PRD §13.2). */
export interface ChartLink {
  symbol: string;
  tf?: TF;
}

const TFS: readonly string[] = ["1m", "5m", "15m", "1h"] satisfies TF[];

export const chartHref = ({ symbol, tf }: ChartLink): string => `/?${new URLSearchParams({ symbol, ...(tf && { tf }) })}`;

/** The chart in the terminal's address, or null when there is none; an unknown timeframe is left out. */
export function chartFromSearch(search: string): ChartLink | null {
  const params = new URLSearchParams(search);
  const symbol = symbolSchema.safeParse(params.get("symbol"));
  if (!symbol.success) return null;
  const tf = params.get("tf");
  return { symbol: symbol.data, ...(tf !== null && TFS.includes(tf) && { tf: tf as TF }) };
}
