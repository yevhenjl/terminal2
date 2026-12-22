import { z } from "zod";

/**
 * An exchange symbol as Binance and Bybit write it: upper-case letters and digits, no separators. Letters are not only
 * Latin: Binance lists contracts like `龙虾USDT` (letters without case are `\p{Lo}`, `\p{M}` are the vowel signs some
 * scripts write as separate characters). Every place that takes a symbol from outside checks it with this one pattern.
 */
export const SYMBOL_PATTERN = /^[0-9\p{Lu}\p{Lo}\p{M}]{2,30}$/u;

export const symbolSchema = z.string().regex(SYMBOL_PATTERN, "symbol must be upper-case, e.g. BTCUSDT");
