// Mapping tables of the v2 form source (ADR-068): which write paths of a v2 `required_fields` row the form may show, and
// what each one looks like. Keyed by path, never by `field_type` (one type serves several paths). Data, not logic.
import type { FieldKind, FieldLayout } from "../../forms/types.js";

/** The row the list sends for the customer's email; the v2 confirm body takes it only at `EMAIL_PATH`. */
export const BARE_EMAIL_PATH = "email";
export const EMAIL_PATH = "payment_method_data.billing.email";

export interface FieldRow {
  readonly kind: FieldKind;
  readonly order: number;
  readonly maxLength: number;
  /** English fallback; the catalogs label by field id (doc 24 §7). */
  readonly label: string;
  readonly autocomplete: string;
  readonly layout: FieldLayout;
}

const DEFAULT_MAX_LENGTH = 255;

// Same order, widths and autocomplete tokens as the v1 form of the same field, so both sources render one layout.
const row = (
  kind: FieldKind,
  order: number,
  label: string,
  autocomplete: string,
  layoutRow: string,
  options: { readonly weight?: number; readonly maxLength?: number } = {},
): FieldRow => ({
  kind,
  order,
  maxLength: options.maxLength ?? DEFAULT_MAX_LENGTH,
  label,
  autocomplete,
  layout: { row: layoutRow, weight: options.weight ?? 1 },
});

/** The paths the tokenize body can carry as form values: billing address, email and phone. */
export const KEPT_ROWS: ReadonlyMap<string, FieldRow> = new Map([
  [
    "payment_method_data.billing.address.first_name",
    row("name", 480, "First Name", "billing given-name", "billing_address_first_name_row"),
  ],
  [
    "payment_method_data.billing.address.last_name",
    row("name", 490, "Last Name", "billing family-name", "billing_address_last_name_row"),
  ],
  [
    EMAIL_PATH,
    row("email", 510, "Email Address", "billing email", "billing_email_row", { maxLength: 254 }),
  ],
  [
    "payment_method_data.billing.phone.country_code",
    row("phone_country_code", 520, "Dialing Code", "billing tel-country-code", "billing_phone_row"),
  ],
  [
    "payment_method_data.billing.phone.number",
    row("phone", 530, "Phone Number", "billing tel-national", "billing_phone_row", {
      weight: 2,
      maxLength: 14,
    }),
  ],
  [
    "payment_method_data.billing.address.line1",
    row("text", 540, "Address Line 1", "billing address-line1", "billing_address_line1_row"),
  ],
  [
    "payment_method_data.billing.address.line2",
    row("text", 550, "Address Line 2", "billing address-line2", "billing_address_line2_row"),
  ],
  [
    "payment_method_data.billing.address.city",
    row("text", 560, "City", "billing address-level2", "billing_city_state_row"),
  ],
  [
    "payment_method_data.billing.address.state",
    row("state", 570, "State/Province", "billing address-level1", "billing_city_state_row"),
  ],
  [
    "payment_method_data.billing.address.country",
    row("country", 580, "Country", "billing country", "billing_country_postal_row"),
  ],
  [
    "payment_method_data.billing.address.zip",
    row("text", 590, "ZIP/Postal Code", "billing postal-code", "billing_country_postal_row"),
  ],
]);

/** The card's own fields: the secure fields and the card element collect them, so the form never shows them and they are not "dropped". */
export const CARD_OWNED_PATHS: ReadonlySet<string> = new Set([
  "payment_method_data.card.card_number",
  "payment_method_data.card.card_exp_month",
  "payment_method_data.card.card_exp_year",
  "payment_method_data.card.card_cvc",
  "payment_method_data.card.card_holder_name",
]);
