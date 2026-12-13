// Card security code validation.
import cardValidator from "card-validator";

import type { OpErrorCode } from "../../errors/codes.js";
import { err, ok, type Result } from "../../lib/result.js";
import type { CardBrand } from "../../public/card-brand.js";
import { getCardBrandSpec } from "./brands.js";

const UNKNOWN_BRAND_LENGTHS = [3, 4];

/** Checks the CVC length for the brand (unknown brand: 3 or 4 digits). */
export function validateCvc(cvc: string, brand?: CardBrand): Result<string, OpErrorCode> {
  const lengths = brand ? [getCardBrandSpec(brand).cvcLength] : UNKNOWN_BRAND_LENGTHS;
  if (cvc === "") return err("cvc_incomplete");
  if (!/^\d+$/.test(cvc)) return err("cvc_invalid");
  if (cardValidator.cvv(cvc, lengths).isValid) return ok(cvc);
  return err(cvc.length < Math.min(...lengths) ? "cvc_incomplete" : "cvc_invalid");
}
