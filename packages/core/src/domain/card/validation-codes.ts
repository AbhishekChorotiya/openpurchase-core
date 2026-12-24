// The problems a card field reports about its own value: the one list of these codes.
import type { OpErrorCode } from "../../errors/codes.js";

export const CARD_VALIDATION_CODES = [
  "card_number_incomplete",
  "card_number_invalid",
  "card_brand_unsupported",
  "expiry_incomplete",
  "expiry_invalid",
  "expiry_in_past",
  "cvc_incomplete",
  "cvc_invalid",
  "cvc_required",
  "field_required",
  "field_invalid",
] as const satisfies readonly OpErrorCode[];
