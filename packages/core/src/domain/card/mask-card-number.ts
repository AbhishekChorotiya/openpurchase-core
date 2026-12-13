// Card number display masking that keeps the caret next to the digit the customer was editing.
import type { CardBrand } from "../../public/card-brand.js";
import { getCardBrandSpec } from "./brands.js";
import { extractDigits, type MaskResult } from "./mask.js";

const UNKNOWN_BRAND_GAPS = [4, 8, 12, 16];
const UNKNOWN_BRAND_MAX_DIGITS = 19;

/**
 * Formats `input` (typed, edited or pasted; spaces and dashes are dropped) into brand-specific groups.
 * `caret` is the caret index in `input`; the returned caret is the index in the returned value.
 */
export function maskCardNumber(input: string, caret: number, brand?: CardBrand): MaskResult {
  const spec = brand ? getCardBrandSpec(brand) : undefined;
  const gaps = spec?.gaps ?? UNKNOWN_BRAND_GAPS;
  const maxDigits = spec ? Math.max(...spec.panLengths) : UNKNOWN_BRAND_MAX_DIGITS;

  const extracted = extractDigits(input, caret);
  const digits = extracted.digits.slice(0, maxDigits);
  const digitsBeforeCaret = Math.min(extracted.digitsBeforeCaret, digits.length);

  let value = "";
  for (let index = 0; index < digits.length; index += 1) {
    if (gaps.includes(index)) value += " ";
    value += digits.charAt(index);
  }
  // A group separator sits between digits, so the caret after digit n is past every gap below n.
  const caretIndex = digitsBeforeCaret + gaps.filter((gap) => gap < digitsBeforeCaret).length;
  return { value, caret: caretIndex };
}
