import { z } from "zod";

/**
 * Letters of a symbol, as a character class for the `u` flag: upper-case ones, and those of scripts without case, as
 * Binance lists contracts like `龙虾USDT` (`\p{Lm}` are marks like the Japanese `ー`, `\p{M}` written-apart vowel signs).
 */
export const SYMBOL_LETTER = String.raw`\p{Lu}\p{Lo}\p{Lm}\p{M}`;

/** An exchange symbol as Binance and Bybit write it: letters and digits, no separators. */
export const SYMBOL_PATTERN = new RegExp(`^[0-9${SYMBOL_LETTER}]{2,30}$`, "u");

export const symbolSchema = z.string().regex(SYMBOL_PATTERN, "symbol must be upper-case, e.g. BTCUSDT");
