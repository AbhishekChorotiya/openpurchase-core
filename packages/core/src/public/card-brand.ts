// Public card network names (doc 13 §2).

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
