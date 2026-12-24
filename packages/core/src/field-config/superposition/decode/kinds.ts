import type { FieldKind } from "../../../forms/form-contracts.js";

// Render types of the card fields the card elements own. They never appear in a schema.
const EXCLUDED = new Set([
  "CardNumber",
  "CardExpiryMonth",
  "CardExpiryYear",
  "Cvc",
  "CardNetwork",
  "LanguagePreference",
]);

// First, last and "card holder" names are all `name` fields; the write path tells them apart, never an array index.
const KINDS: Readonly<Record<string, FieldKind>> = {
  Generic: "text",
  FirstName: "name",
  LastName: "name",
  CardHolderName: "name",
  Email: "email",
  Phone: "phone",
  PhoneCountryCode: "phone_country_code",
  Country: "country",
  State: "state",
  Dropdown: "select",
  DateOfBirth: "date_of_birth",
  BankNamesSelect: "bank",
};

export type KindLookup =
  | { readonly status: "kind"; readonly kind: FieldKind }
  | { readonly status: "excluded" }
  | { readonly status: "unknown" };

/** Maps a backend `_field_render_type` to a field kind. Unknown types are reported so the caller can fall back to `text`. */
export function lookupKind(renderType: string | undefined): KindLookup {
  if (renderType === undefined) return { status: "unknown" };
  if (EXCLUDED.has(renderType)) return { status: "excluded" };
  if (Object.hasOwn(KINDS, renderType)) {
    const kind = KINDS[renderType];
    if (kind !== undefined) return { status: "kind", kind };
  }
  return { status: "unknown" };
}
