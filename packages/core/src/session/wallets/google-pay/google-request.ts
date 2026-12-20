// Builds Google's `PaymentDataRequest` from the E3 entry and the charge total. Pure: the host only calls
// `loadPaymentData(request)` with what it is given and never changes a value of it.
import type {
  GooglePayMethod,
  GooglePaySheet,
} from "../../../api/readers/session-tokens/google-pay.js";
import { type ChargeTotal, priceOf } from "../sheet/charge-total.js";
import type {
  AskedContacts,
  CollectOptions,
  Confirmation,
  SheetLabels,
} from "../sheet/sheet-options.js";
import type { ContactNeed } from "../sheet/wallet-contacts.js";

// The sheet's contact fields: what the server flags, the form's required fields and the merchant's `collect` ask for.
// Google's phone belongs to an address, so it also says which address carries it.
export interface GoogleSheetContacts extends AskedContacts {
  readonly billingPhone: boolean;
  readonly shippingPhone: boolean;
}

export function sheetContacts(
  sheet: GooglePaySheet,
  needs: ReadonlySet<ContactNeed>,
  collect: CollectOptions,
): GoogleSheetContacts {
  const methods = sheet.allowedPaymentMethods;
  const hasBillingPhone =
    needs.has("billingPhone") || methods.some((method) => method.isBillingPhoneRequired);
  const hasShipping =
    needs.has("shippingPhone") ||
    needs.has("shipping") ||
    collect.shippingAddress === true ||
    sheet.isShippingAddressRequired;
  const hasShippingPhone =
    hasShipping && (needs.has("shippingPhone") || sheet.isShippingPhoneRequired);
  return {
    email: needs.has("email") || collect.email === true || sheet.isEmailRequired,
    phone: hasBillingPhone || hasShippingPhone,
    // A phone number is a part of the billing address in Google's sheet.
    billingAddress:
      hasBillingPhone ||
      needs.has("billing") ||
      collect.billingAddress === true ||
      methods.some((method) => method.billingAddressRequired === true),
    billingPhone: hasBillingPhone,
    shippingAddress: hasShipping,
    shippingPhone: hasShippingPhone,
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

// Google's `allowedPaymentMethods` entry. The billing address parameters come from `contacts`, which already reads the
// server's own flags.
function toGoogleMethod(method: GooglePayMethod, contacts: GoogleSheetContacts) {
  return {
    type: method.type,
    parameters: {
      allowedAuthMethods: method.allowedAuthMethods,
      allowedCardNetworks: method.allowedCardNetworks,
      ...(method.billingAddressRequired !== undefined && {
        billingAddressRequired: method.billingAddressRequired,
      }),
      ...(method.assuranceDetailsRequired !== undefined && {
        assuranceDetailsRequired: method.assuranceDetailsRequired,
      }),
      ...(method.allowCreditCards !== undefined && { allowCreditCards: method.allowCreditCards }),
      ...(contacts.billingAddress && {
        billingAddressRequired: true,
        billingAddressParameters: { format: "FULL", phoneNumberRequired: contacts.billingPhone },
      }),
    },
    tokenizationSpecification: {
      type: method.tokenizationType,
      parameters: method.tokenizationParameters,
    },
  };
}

type DisplayItem = GooglePayRequest["transactionInfo"]["displayItems"][number];

export function buildGoogleRequest(input: {
  readonly sheet: GooglePaySheet;
  readonly charge: ChargeTotal;
  readonly contacts: GoogleSheetContacts;
  readonly labels: SheetLabels;
  readonly confirmation: Confirmation;
}): GooglePayRequest {
  const { sheet, charge, contacts, labels, confirmation } = input;
  const item = (label: string, type: DisplayItem["type"], minor: number): DisplayItem => ({
    label,
    type,
    price: priceOf(charge, minor),
    status: "FINAL",
  });
  const { merchantId, merchantName } = sheet;
  return {
    apiVersion: 2,
    apiVersionMinor: 0,
    allowedPaymentMethods: sheet.allowedPaymentMethods.map((method) =>
      toGoogleMethod(method, contacts),
    ),
    merchantInfo: { merchantName, ...(merchantId && { merchantId }) },
    transactionInfo: {
      // The backend sends an empty string when the payment has no country; Google takes none better than a blank one.
      ...(sheet.countryCode && { countryCode: sheet.countryCode }),
      currencyCode: sheet.currencyCode,
      totalPriceStatus: "FINAL",
      totalPrice: priceOf(charge, charge.minor),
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
    ...(contacts.shippingAddress && {
      shippingAddressRequired: true,
      shippingAddressParameters: { phoneNumberRequired: contacts.shippingPhone },
    }),
  };
}
