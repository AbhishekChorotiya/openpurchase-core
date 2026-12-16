// Builds Google's `PaymentDataRequest` from the E3 entry and the charge total. Pure: the host only calls
// `loadPaymentData(request)` with what it is given and never changes a value of it.
import type { GooglePaySheetWire } from "../../api/readers/session-tokens.js";
import { type ChargeTotal, formatMajor } from "./charge-total.js";
import type { ContactNeed } from "./google-authorization.js";

// The sheet's contact fields: what the server flags, the form's required fields and the merchant's `collect` ask for.
export interface SheetContacts {
  readonly email: boolean;
  readonly billing: boolean;
  readonly billingPhone: boolean;
  readonly shipping: boolean;
  readonly shippingPhone: boolean;
}

// The merchant's `collect` option of the express element. There is no phone key: the backend's phone format is not
// verified, so a phone is asked for only where the server's flags or the form need it.
export interface CollectOptions {
  readonly email?: boolean;
  readonly billingAddress?: boolean;
  readonly shippingAddress?: boolean;
}

// Whether the sheet pays at once (`auto`, the authorization callback answers inside the sheet) or closes and leaves the
// token to the merchant's confirm (`manual`).
export type Confirmation = "auto" | "manual";

// Customer-facing texts of the sheet, in the session locale (the controller's catalog).
export interface SheetLabels {
  readonly total: string;
  readonly subtotal: string;
  readonly shipping: string;
  readonly tax: string;
}

export function sheetContacts(
  sheet: GooglePaySheetWire,
  needs: ReadonlySet<ContactNeed>,
  collect: CollectOptions,
): SheetContacts {
  const methods = sheet.allowed_payment_methods.map((method) => method.parameters);
  const hasBillingPhone =
    needs.has("billingPhone") ||
    methods.some((parameters) => parameters.billing_address_parameters?.phone_number_required);
  const hasShipping =
    needs.has("shippingPhone") ||
    needs.has("shipping") ||
    collect.shippingAddress === true ||
    sheet.shipping_address_required;
  return {
    email: needs.has("email") || collect.email === true || sheet.email_required,
    // A phone number is a part of the billing address in Google's sheet.
    billing:
      hasBillingPhone ||
      needs.has("billing") ||
      collect.billingAddress === true ||
      methods.some((parameters) => parameters.billing_address_required === true),
    billingPhone: hasBillingPhone,
    shipping: hasShipping,
    shippingPhone:
      hasShipping &&
      (needs.has("shippingPhone") || sheet.shipping_address_parameters.phone_number_required),
  };
}

export interface GooglePayRequest {
  readonly apiVersion: 2;
  readonly apiVersionMinor: 0;
  readonly allowedPaymentMethods: readonly unknown[];
  readonly merchantInfo: { readonly merchantName: string; readonly merchantId?: string };
  readonly transactionInfo: {
    readonly countryCode?: string;
    readonly currencyCode: string;
    readonly totalPriceStatus: "FINAL";
    readonly totalPrice: string;
    readonly totalPriceLabel: string;
    readonly displayItems: readonly {
      readonly label: string;
      readonly type: "SUBTOTAL" | "LINE_ITEM" | "TAX";
      readonly price: string;
      readonly status: "FINAL";
    }[];
  };
  // With no `onPaymentDataChanged` callback, Google never asks for a live repricing (fixed shipping only). Manual
  // confirmation has no intent at all: the sheet closes when the customer approves, and no callback keeps it open.
  readonly callbackIntents: readonly ["PAYMENT_AUTHORIZATION"] | readonly [];
  readonly emailRequired?: boolean;
  readonly shippingAddressRequired?: boolean;
  readonly shippingAddressParameters?: { readonly phoneNumberRequired: boolean };
}

// An optional wire value as a key of Google's object; the backend's null (an absent optional) is left out, as Google does not take it.
const given = <V>(key: string, value: V | null | undefined): Record<string, V> =>
  value === null || value === undefined ? {} : { [key]: value };

// Google's `allowedPaymentMethods` entry, key by key. The billing address parameters come from `contacts`, which already
// reads the server's own flags.
function toGoogleMethod(
  method: GooglePaySheetWire["allowed_payment_methods"][number],
  contacts: SheetContacts,
) {
  const { parameters, tokenization_specification: tokenization } = method;
  const gateway = tokenization.parameters;
  return {
    type: method.type,
    parameters: {
      allowedAuthMethods: parameters.allowed_auth_methods,
      allowedCardNetworks: parameters.allowed_card_networks,
      ...given("billingAddressRequired", parameters.billing_address_required),
      ...given("assuranceDetailsRequired", parameters.assurance_details_required),
      ...given("allowCreditCards", parameters.allow_credit_cards),
      ...(contacts.billing && {
        billingAddressRequired: true,
        billingAddressParameters: { format: "FULL", phoneNumberRequired: contacts.billingPhone },
      }),
    },
    tokenizationSpecification: {
      type: tokenization.type,
      parameters: {
        ...given("gateway", gateway.gateway),
        ...given("gatewayMerchantId", gateway.gateway_merchant_id),
        ...given("stripe:version", gateway["stripe:version"]),
        ...given("stripe:publishableKey", gateway["stripe:publishableKey"]),
        ...given("protocolVersion", gateway.protocol_version),
      },
    },
  };
}

type DisplayItem = GooglePayRequest["transactionInfo"]["displayItems"][number];

export function buildGoogleRequest(input: {
  readonly sheet: GooglePaySheetWire;
  readonly charge: ChargeTotal;
  readonly contacts: SheetContacts;
  readonly labels: SheetLabels;
  readonly confirmation: Confirmation;
}): GooglePayRequest {
  const { sheet, charge, contacts, labels, confirmation } = input;
  const item = (label: string, type: DisplayItem["type"], minor: number): DisplayItem => ({
    label,
    type,
    price: formatMajor(minor, charge.exponent),
    status: "FINAL",
  });
  const { merchant_id: merchantId, merchant_name: merchantName } = sheet.merchant_info;
  const transaction = sheet.transaction_info;
  return {
    apiVersion: 2,
    apiVersionMinor: 0,
    allowedPaymentMethods: sheet.allowed_payment_methods.map((method) =>
      toGoogleMethod(method, contacts),
    ),
    merchantInfo: { merchantName, ...(merchantId && { merchantId }) },
    transactionInfo: {
      // The backend sends an empty string when the payment has no country; Google takes none better than a blank one.
      ...(transaction.country_code && { countryCode: transaction.country_code }),
      currencyCode: transaction.currency_code,
      totalPriceStatus: "FINAL",
      totalPrice: formatMajor(charge.minor, charge.exponent),
      totalPriceLabel: labels.total,
      // Google asks for the items when authorization callbacks are used; they add up to the total by construction.
      displayItems: [
        item(labels.subtotal, "SUBTOTAL", charge.amount),
        ...(charge.shipping > 0 ? [item(labels.shipping, "LINE_ITEM", charge.shipping)] : []),
        ...(charge.tax > 0 ? [item(labels.tax, "TAX", charge.tax)] : []),
      ],
    },
    callbackIntents: confirmation === "manual" ? [] : ["PAYMENT_AUTHORIZATION"],
    ...(contacts.email && { emailRequired: true }),
    ...(contacts.shipping && {
      shippingAddressRequired: true,
      shippingAddressParameters: { phoneNumberRequired: contacts.shippingPhone },
    }),
  };
}

// PRODUCTION needs the build to say so and a production key; anything else is TEST (m3 decision 8).
export function googleEnvironment(input: {
  readonly build: "production" | "test";
  readonly publishableKey: string;
}): "PRODUCTION" | "TEST" {
  return input.build === "production" && input.publishableKey.startsWith("pk_prd_")
    ? "PRODUCTION"
    : "TEST";
}
