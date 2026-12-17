// Builds Apple's `ApplePayPaymentRequest` from the E3 entry and the charge total. Pure: the page only calls
// `new ApplePaySession(version, request)` with what it is given and never changes a value of it. Every field used exists
// from version 3 on, so the page may pick any version it supports.
import type { ApplePaySessionTokenEntry } from "../../api/readers/session-tokens.js";
import { type ChargeTotal, formatMajor } from "./charge-total.js";
import type { CollectOptions, SheetLabels } from "./google-request.js";
import type { ContactNeed } from "./wallet-contacts.js";

// What E3 sent for the sheet, as the reader keeps it.
type AppleEntryRequest = ApplePaySessionTokenEntry["paymentRequest"];

type ContactField = "postalAddress" | "name" | "email" | "phone";

export interface ApplePayRequest {
  readonly countryCode: string;
  readonly currencyCode: string;
  readonly merchantCapabilities: readonly string[];
  readonly supportedNetworks: readonly string[];
  readonly total: { readonly label: string; readonly type: "final"; readonly amount: string };
  readonly lineItems: readonly {
    readonly label: string;
    readonly type: "final";
    readonly amount: string;
  }[];
  readonly requiredBillingContactFields?: readonly ContactField[];
  readonly requiredShippingContactFields?: readonly ContactField[];
}

export interface AppleSheetContacts {
  readonly email: boolean;
  readonly phone: boolean;
  readonly billingAddress: boolean;
  readonly shippingAddress: boolean;
}

// The sheet's contact fields: what the backend's flags, the form's required fields and the merchant's `collect` ask for.
// Phone comes from the flags and the form only: the merchant's `collect` has no phone (its format is unverified), so Apple
// is never asked for a number that would then be dropped. Apple returns the email and the phone with the shipping contact.
export function appleSheetContacts(
  wire: AppleEntryRequest,
  needs: ReadonlySet<ContactNeed>,
  collect: CollectOptions,
): AppleSheetContacts {
  const billing = wire.required_billing_contact_fields ?? [];
  const shipping = wire.required_shipping_contact_fields ?? [];
  const flagged = (field: string): boolean => billing.includes(field) || shipping.includes(field);
  return {
    email: needs.has("email") || collect.email === true || flagged("email"),
    phone: needs.has("billingPhone") || needs.has("shippingPhone") || flagged("phone"),
    billingAddress:
      needs.has("billing") || collect.billingAddress === true || billing.includes("postalAddress"),
    shippingAddress:
      needs.has("shipping") ||
      collect.shippingAddress === true ||
      shipping.includes("postalAddress"),
  };
}

export function buildAppleRequest(input: {
  readonly wire: AppleEntryRequest;
  readonly charge: ChargeTotal;
  readonly contacts: AppleSheetContacts;
  readonly labels: SheetLabels;
}): ApplePayRequest {
  const { wire, charge, contacts, labels } = input;
  const item = (label: string, minor: number) => ({
    label,
    type: "final" as const,
    amount: formatMajor(minor, charge.exponent),
  });
  // A name goes with an address; an email or a phone alone is a contact row without one.
  const address = (isAsked: boolean): readonly ContactField[] =>
    isAsked ? ["postalAddress", "name"] : [];
  const billing = address(contacts.billingAddress);
  const shipping = [
    ...address(contacts.shippingAddress),
    ...(contacts.email ? (["email"] as const) : []),
    ...(contacts.phone ? (["phone"] as const) : []),
  ];
  return {
    countryCode: wire.country_code,
    currencyCode: wire.currency_code,
    merchantCapabilities: wire.merchant_capabilities?.length
      ? wire.merchant_capabilities
      : ["supports3DS"],
    supportedNetworks: wire.supported_networks ?? [],
    // The label is the merchant's name as the backend sent it: Apple shows it as "Pay <label>".
    total: item(wire.total.label || labels.total, charge.minor),
    // They add up to the total by construction.
    lineItems: [
      item(labels.subtotal, charge.amount),
      ...(charge.shipping > 0 ? [item(labels.shipping, charge.shipping)] : []),
      ...(charge.tax > 0 ? [item(labels.tax, charge.tax)] : []),
    ],
    ...(billing.length > 0 && { requiredBillingContactFields: billing }),
    ...(shipping.length > 0 && { requiredShippingContactFields: shipping }),
  };
}
