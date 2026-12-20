// Builds Apple's `ApplePayPaymentRequest` from the E3 entry and the charge total. Pure: the page only calls
// `new ApplePaySession(version, request)` with what it is given and never changes a value of it. Every field used exists
// from version 3 on, so the page may pick any version it supports.
import type { ApplePaySheet } from "../../../api/readers/session-tokens/apple-pay.js";
import { type ChargeTotal, priceOf } from "../sheet/charge-total.js";
import type { AskedContacts, CollectOptions, SheetLabels } from "../sheet/sheet-options.js";
import type { ContactNeed } from "../sheet/wallet-contacts.js";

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

// The sheet's contact fields: what the backend's flags, the form's required fields and the merchant's `collect` ask for.
// Phone comes from the flags and the form only: the merchant's `collect` has no phone (its format is unverified), so Apple
// is never asked for a number that would then be dropped. Apple returns the email and the phone with the shipping contact.
export function appleSheetContacts(
  sheet: ApplePaySheet,
  needs: ReadonlySet<ContactNeed>,
  collect: CollectOptions,
): AskedContacts {
  const billing = sheet.requiredBillingContactFields;
  const shipping = sheet.requiredShippingContactFields;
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
  readonly sheet: ApplePaySheet;
  readonly charge: ChargeTotal;
  readonly contacts: AskedContacts;
  readonly labels: SheetLabels;
}): ApplePayRequest {
  const { sheet, charge, contacts, labels } = input;
  const item = (label: string, minor: number) => ({
    label,
    type: "final" as const,
    amount: priceOf(charge, minor),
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
    countryCode: sheet.countryCode,
    currencyCode: sheet.currencyCode,
    merchantCapabilities: sheet.merchantCapabilities.length
      ? sheet.merchantCapabilities
      : ["supports3DS"],
    supportedNetworks: sheet.supportedNetworks,
    // The label is the merchant's name as the backend sent it: Apple shows it as "Pay <label>".
    total: item(sheet.totalLabel || labels.total, charge.minor),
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
