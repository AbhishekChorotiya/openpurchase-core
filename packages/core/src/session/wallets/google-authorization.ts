// What the Google Pay sheet hands back (the host reduces Google's `PaymentData` to these fields), and how its contacts
// become form values. The sheet can only fill the ids in CONTACT_FIELDS, so a required field outside the table makes the
// wallet unavailable before the sheet opens instead of failing after the customer paid.
import type { GooglePayPaymentData } from "../../api/requests/confirm/confirm-request-input.js";
import type { FieldId } from "../../forms/types.js";
import { markSensitive, revealSensitive, type Sensitive } from "../../lib/sensitive.js";

interface GooglePayAddress {
  readonly name?: string;
  readonly address1?: string;
  readonly address2?: string;
  readonly address3?: string;
  readonly locality?: string;
  readonly administrativeArea?: string;
  readonly postalCode?: string;
  readonly countryCode?: string;
  readonly phoneNumber?: string;
}

// SECURITY: every field is customer data or a payment token; the whole value travels as `Sensitive`.
export interface GooglePayAuthorization {
  readonly paymentMethodData: GooglePayPaymentData & {
    readonly info: { readonly billingAddress?: GooglePayAddress };
  };
  readonly email?: string;
  readonly shippingAddress?: GooglePayAddress;
}

// What the sheet has to ask for so that a field can be filled.
export type ContactNeed = "billing" | "billingPhone" | "email" | "shipping" | "shippingPhone";

interface ContactField {
  readonly need: ContactNeed;
  read(authorization: GooglePayAuthorization): string | undefined;
}

// Google gives one name string; the backend wants both parts.
function splitName(name: string | undefined): { first?: string; last?: string } {
  const [first, ...rest] = (name ?? "").trim().split(/\s+/);
  const last = rest.join(" ");
  return { ...(first && { first }), ...(last && { last }) };
}

const ADDRESS_PARTS: readonly (readonly [
  part: string,
  read: (address: GooglePayAddress) => string | undefined,
])[] = [
  ["first_name", (address) => splitName(address.name).first],
  ["last_name", (address) => splitName(address.name).last],
  ["line1", (address) => address.address1],
  ["line2", (address) => address.address2],
  ["line3", (address) => address.address3],
  ["city", (address) => address.locality],
  ["state", (address) => address.administrativeArea],
  ["zip", (address) => address.postalCode],
  ["country", (address) => address.countryCode],
];

// Google writes phone numbers with spaces and dashes; the backend wants the bare number.
const bareNumber = (value: string | undefined): string | undefined =>
  value?.replace(/[\s().-]/g, "");

const billingOf = (authorization: GooglePayAuthorization): GooglePayAddress =>
  authorization.paymentMethodData.info.billingAddress ?? {};

type FieldEntry = readonly [FieldId, ContactField];

const addressFields = (
  prefix: string,
  need: ContactNeed,
  addressOf: (authorization: GooglePayAuthorization) => GooglePayAddress,
): FieldEntry[] =>
  ADDRESS_PARTS.map(([part, read]) => [
    `${prefix}.address.${part}`,
    { need, read: (authorization) => read(addressOf(authorization)) },
  ]);

const OTHER_FIELDS: FieldEntry[] = [
  [
    "billing.phone.number",
    { need: "billingPhone", read: (a) => bareNumber(billingOf(a).phoneNumber) },
  ],
  [
    "shipping.phone.number",
    { need: "shippingPhone", read: (a) => bareNumber(a.shippingAddress?.phoneNumber) },
  ],
  // The billing email is the input `email` (the form engine folds `billing.email` into it); the shipping one stays apart.
  ["email", { need: "email", read: (a) => a.email }],
  ["shipping.email", { need: "email", read: (a) => a.email }],
];

const CONTACT_FIELDS: Readonly<Record<FieldId, ContactField>> = Object.fromEntries([
  ...addressFields("billing", "billing", billingOf),
  ...addressFields("shipping", "shipping", (a) => a.shippingAddress ?? {}),
  ...OTHER_FIELDS,
]);

// What the sheet must collect for these required ids, or none when one of them is a field it cannot fill.
export function contactNeeds(ids: readonly FieldId[]): ReadonlySet<ContactNeed> | undefined {
  const needs = new Set<ContactNeed>();
  for (const id of ids) {
    const field = Object.hasOwn(CONTACT_FIELDS, id) ? CONTACT_FIELDS[id] : undefined;
    if (field === undefined) return undefined;
    needs.add(field.need);
  }
  return needs;
}

// The sheet's contacts as form values; the form engine keeps only the ids its schema lists.
export function contactValues(
  authorization: Sensitive<GooglePayAuthorization>,
): Sensitive<Record<FieldId, string>> {
  // SECURITY: revealed only to read the contact fields; they are marked again at once.
  const revealed = revealSensitive(authorization);
  const values: Record<FieldId, string> = {};
  for (const [id, field] of Object.entries(CONTACT_FIELDS)) {
    const value = field.read(revealed)?.trim();
    if (value) values[id] = value;
  }
  return markSensitive(values);
}
