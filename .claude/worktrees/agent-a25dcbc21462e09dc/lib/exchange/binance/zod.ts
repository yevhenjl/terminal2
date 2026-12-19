import { z } from "zod";

/** Binance sends prices and quantities as decimal strings. */
export const decimal = z.string().transform(Number).pipe(z.number().finite());
