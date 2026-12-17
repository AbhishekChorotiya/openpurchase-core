// Expiry display masking: `MM / YY`.
import { extractDigits, type MaskResult } from "./input-mask.js";

const SEPARATOR = " / ";
const MONTH_DIGITS = 2;
const MAX_DIGITS = 4;

/** Formats `input` as `MM / YY`; months 2-9 get a leading 0 and the separator can be deleted. */
export function maskExpiry(input: string, caret: number): MaskResult {
  const extracted = extractDigits(input, caret);
  let digits = extracted.digits;
  let digitsBeforeCaret = extracted.digitsBeforeCaret;

  // A first digit of 2-9 can only be a month, so write it as 0M.
  if (/^[2-9]/.test(digits)) {
    digits = `0${digits}`;
    if (digitsBeforeCaret > 0) digitsBeforeCaret += 1;
  }
  digits = digits.slice(0, MAX_DIGITS);
  digitsBeforeCaret = Math.min(digitsBeforeCaret, digits.length);

  if (digits.length < MONTH_DIGITS) return { value: digits, caret: digitsBeforeCaret };

  const month = digits.slice(0, MONTH_DIGITS);
  const year = digits.slice(MONTH_DIGITS);
  if (year === "") {
    // Add the separator when the month was just completed. A "/" already in the input means the
    // customer is deleting back through it, so it must not come back.
    const isDeleting = input.includes("/");
    if (isDeleting) return { value: month, caret: digitsBeforeCaret };
    return {
      value: `${month}${SEPARATOR}`,
      caret:
        digitsBeforeCaret === MONTH_DIGITS ? month.length + SEPARATOR.length : digitsBeforeCaret,
    };
  }
  const caretIndex =
    digitsBeforeCaret <= MONTH_DIGITS ? digitsBeforeCaret : digitsBeforeCaret + SEPARATOR.length;
  return { value: `${month}${SEPARATOR}${year}`, caret: caretIndex };
}
