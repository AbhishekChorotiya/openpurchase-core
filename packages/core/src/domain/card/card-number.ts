// Card number validation: length, Luhn and allowed brands.
import { err, ok, type Result } from "../../lib/result.js";
import type { OpErrorCode } from "../../errors/codes.js";
import type { CardBrand } from "../../public/card-brand.js";
import { getCardBrandSpec } from "./brands.js";
import { detectBrand } from "./detect-brand.js";

export interface CardNumberOptions {
  /** Brands the payment accepts; omit to accept every brand. */
  readonly allowedBrands?: readonly CardBrand[];
}

export interface ValidCardNumber {
  /** Digits only. */
  readonly digits: string;
  readonly brand: CardBrand;
  /** `possible` when another brand also fits and passes the same checks. */
  readonly certainty: "certain" | "possible";
}

const CHAR_CODE_0 = 48;

function doubledDigit(digit: number): number {
  const doubled = digit * 2;
  return doubled > 9 ? doubled - 9 : doubled;
}

export function passesLuhn(digits: string): boolean {
  let sum = 0;
  let isDoubled = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    const digit = digits.charCodeAt(index) - CHAR_CODE_0;
    sum += isDoubled ? doubledDigit(digit) : digit;
    isDoubled = !isDoubled;
  }
  return sum % 10 === 0;
}

export function validateCardNumber(
  pan: string,
  options: CardNumberOptions = {},
): Result<ValidCardNumber, OpErrorCode> {
  // Spaces and dashes are formatting; anything else that is not a digit is wrong.
  const digits = pan.replace(/[\s-]/g, "");
  if (digits === "") return err("card_number_incomplete");
  if (!/^\d+$/.test(digits)) return err("card_number_invalid");

  const matches = detectBrand(digits);
  // No brand fits the prefix, so more digits cannot fix it.
  if (matches.length === 0) return err("card_number_invalid");

  const specs = matches.map((match) => getCardBrandSpec(match.brand));
  const fitting = specs.filter((spec) => spec.panLengths.includes(digits.length));
  if (fitting.length === 0) {
    const longest = Math.max(...specs.flatMap((spec) => spec.panLengths));
    return err(digits.length < longest ? "card_number_incomplete" : "card_number_invalid");
  }

  const valid = fitting.filter((spec) => !spec.luhn || passesLuhn(digits));
  if (valid.length === 0) return err("card_number_invalid");

  const allowed = options.allowedBrands;
  const accepted = allowed ? valid.filter((spec) => allowed.includes(spec.brand)) : valid;
  const [first] = accepted;
  if (!first) return err("card_brand_unsupported");
  return ok({
    digits,
    brand: first.brand,
    certainty: accepted.length === 1 && matches.length === 1 ? "certain" : "possible",
  });
}
