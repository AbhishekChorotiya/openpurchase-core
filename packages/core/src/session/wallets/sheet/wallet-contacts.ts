// The contacts a wallet sheet hands back, in one neutral shape, and how they become form values. Each wallet's adapter
// reads its own sheet's contacts into `WalletContacts`; the sheet can only fill the ids in CONTACT_FIELDS, so a required
// field outside the table makes the wallet unavailable before the sheet opens instead of failing after the customer paid.
import type { PlannedFieldId } from "../../../forms/form-contracts.js";
import { markSensitive, revealSensitive, type Sensitive } from "../../../lib/brand.js";

// What the sheet has to ask for so that a field can be filled.
export type ContactNeed = "billing" | "billingPhone" | "email" | "shipping" | "shippingPhone";

export interface WalletAddress {
  readonly firstName?: string;
  readonly lastName?: string;
  readonly line1?: string;
  readonly line2?: string;
  readonly line3?: string;
  readonly city?: string;
  readonly state?: string;
  readonly zip?: string;
  readonly country?: string;
  readonly phone?: string;
}

// SECURITY: customer data; a value of this type travels as `Sensitive`.
export interface WalletContacts {
  readonly billing?: WalletAddress;
  readonly shipping?: WalletAddress;
  readonly email?: string;
}

interface ContactField {
  readonly need: ContactNeed;
  read(contacts: WalletContacts): string | undefined;
}

type FieldEntry = readonly [PlannedFieldId, ContactField];

// Wallets write phone numbers with spaces and dashes; the backend wants the bare number.
export const bareNumber = (value: string | undefined): string | undefined =>
  value?.replace(/[\s().-]/g, "");

const ADDRESS_PARTS: readonly (readonly [part: string, key: keyof WalletAddress])[] = [
  ["first_name", "firstName"],
  ["last_name", "lastName"],
  ["line1", "line1"],
  ["line2", "line2"],
  ["line3", "line3"],
  ["city", "city"],
  ["state", "state"],
  ["zip", "zip"],
  ["country", "country"],
];

const addressFields = (prefix: "billing" | "shipping", need: ContactNeed): readonly FieldEntry[] =>
  ADDRESS_PARTS.map(([part, key]) => [
    `${prefix}.address.${part}`,
    { need, read: (contacts) => contacts[prefix]?.[key] },
  ]);

const OTHER_FIELDS: readonly FieldEntry[] = [
  ["billing.phone.number", { need: "billingPhone", read: (c) => c.billing?.phone }],
  ["shipping.phone.number", { need: "shippingPhone", read: (c) => c.shipping?.phone }],
  // The billing email is the input `email` (the form engine folds `billing.email` into it); the shipping one stays apart.
  ["email", { need: "email", read: (c) => c.email }],
  ["shipping.email", { need: "email", read: (c) => c.email }],
];

const CONTACT_FIELDS: Readonly<Record<PlannedFieldId, ContactField>> = Object.fromEntries([
  ...addressFields("billing", "billing"),
  ...addressFields("shipping", "shipping"),
  ...OTHER_FIELDS,
]);

// What the sheet must collect for these required ids, or none when one of them is a field it cannot fill.
export function contactNeeds(ids: readonly PlannedFieldId[]): ReadonlySet<ContactNeed> | undefined {
  const needs = new Set<ContactNeed>();
  for (const id of ids) {
    const field = Object.hasOwn(CONTACT_FIELDS, id) ? CONTACT_FIELDS[id] : undefined;
    if (field === undefined) return undefined;
    needs.add(field.need);
  }
  return needs;
}

// The sheet's contacts as form values; the form engine keeps only the ids its schema lists.
export function contactFormValues(
  contacts: Sensitive<WalletContacts>,
): Sensitive<Record<PlannedFieldId, string>> {
  // SECURITY: revealed only to read the contact fields; they are marked again at once.
  const revealed = revealSensitive(contacts);
  const values: Record<PlannedFieldId, string> = {};
  for (const [id, field] of Object.entries(CONTACT_FIELDS)) {
    const value = field.read(revealed)?.trim();
    if (value) values[id] = value;
  }
  return markSensitive(values);
}
