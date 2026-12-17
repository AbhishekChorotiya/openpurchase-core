// Card network names (doc 13 §2). Defined in the domain layer so its card rules need no import from `public`; `public` re-exports it as the merchant-facing type.

/** A card network the SDK recognises. An unrecognised network has no brand. */
export type CardBrand =
  | "visa"
  | "mastercard"
  | "amex"
  | "discover"
  | "diners"
  | "jcb"
  | "unionpay"
  | "maestro"
  | "rupay"
  | "cartes_bancaires"
  | "interac"
  | "elo"
  | "mir"
  | "eftpos_au";
