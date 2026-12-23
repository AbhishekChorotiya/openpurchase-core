// Google Pay's entry of E3: the sheet and the reader. A delayed (third-party) token has its own untagged variant.
import * as z from "zod/mini";

import type {
  GooglePayAllowedPaymentMethodWire,
  GooglePaySessionTokenWire,
  GooglePayThirdPartyTokenWire,
} from "../../wire/session-tokens.js";
import { type ContractReporter, reportSchemaMismatch } from "../../tolerant.js";
import {
  ENTRIES_PATH,
  type EntryReading,
  isFlow,
  readFlow,
  sdkNextActionSchema,
  type SessionTokenEntryBase,
  unavailable,
} from "./session-token-entry.js";

// One of Google's `allowedPaymentMethods`, with the contact flags the server sets.
export interface GooglePayMethod {
  readonly type: string;
  readonly allowedAuthMethods: readonly string[];
  readonly allowedCardNetworks: readonly string[];
  // Absent when the backend sent none.
  readonly billingAddressRequired?: boolean;
  readonly assuranceDetailsRequired?: boolean;
  readonly allowCreditCards?: boolean;
  readonly isBillingPhoneRequired: boolean;
  readonly tokenizationType: string;
  // The gateway's tokenization parameters (`gateway`, `gatewayMerchantId`, ...) under the names Google takes; the
  // connector decides which exist, so nothing downstream names one.
  readonly tokenizationParameters: Readonly<Record<string, string>>;
}

export interface GooglePaySheet {
  readonly merchantName: string;
  // Absent when the backend sent none or an empty one.
  readonly merchantId?: string;
  readonly isShippingAddressRequired: boolean;
  readonly isShippingPhoneRequired: boolean;
  readonly isEmailRequired: boolean;
  readonly allowedPaymentMethods: readonly GooglePayMethod[];
  // Empty when the payment has no country.
  readonly countryCode: string;
  readonly currencyCode: string;
  // Major-unit string, e.g. "65.40".
  readonly totalPrice: string;
}

export interface GooglePaySessionTokenEntry extends SessionTokenEntryBase {
  readonly wallet: "google_pay";
  readonly sheet: GooglePaySheet;
}

const googleMethodSchema: z.ZodMiniType<GooglePayAllowedPaymentMethodWire> = z.looseObject({
  type: z.string(),
  parameters: z.looseObject({
    allowed_auth_methods: z.array(z.string()),
    allowed_card_networks: z.array(z.string()),
    billing_address_required: z.nullish(z.boolean()),
    billing_address_parameters: z.nullish(
      z.looseObject({ phone_number_required: z.boolean(), format: z.string() }),
    ),
    assurance_details_required: z.nullish(z.boolean()),
    allow_credit_cards: z.nullish(z.boolean()),
  }),
  tokenization_specification: z.looseObject({
    type: z.string(),
    parameters: z.looseObject({
      gateway: z.nullish(z.string()),
      gateway_merchant_id: z.nullish(z.string()),
      "stripe:version": z.nullish(z.string()),
      "stripe:publishableKey": z.nullish(z.string()),
      protocol_version: z.nullish(z.string()),
    }),
  }),
});

const googlePaySchema: z.ZodMiniType<GooglePaySessionTokenWire> = z.object({
  merchant_info: z.looseObject({
    merchant_id: z.nullish(z.string()),
    merchant_name: z.string(),
  }),
  shipping_address_required: z.boolean(),
  email_required: z.boolean(),
  shipping_address_parameters: z.looseObject({ phone_number_required: z.boolean() }),
  allowed_payment_methods: z.array(googleMethodSchema),
  transaction_info: z.looseObject({
    country_code: z.string(),
    currency_code: z.string(),
    total_price_status: z.string(),
    total_price: z.string(),
  }),
  delayed_session_token: z.boolean(),
  connector: z.string(),
  sdk_next_action: sdkNextActionSchema,
});

// The other untagged variant, and the first thing to check: a delayed token carries no sheet data.
const googlePayThirdPartySchema: z.ZodMiniType<GooglePayThirdPartyTokenWire> = z.object({
  delayed_session_token: z.boolean(),
  connector: z.string(),
  sdk_next_action: sdkNextActionSchema,
});

// Google's tokenization parameters by the key the backend sends and the key Google takes; a null is left out.
const TOKENIZATION_PARAMETERS = [
  ["gateway", "gateway"],
  ["gateway_merchant_id", "gatewayMerchantId"],
  ["stripe:version", "stripe:version"],
  ["stripe:publishableKey", "stripe:publishableKey"],
  ["protocol_version", "protocolVersion"],
] as const;

// An optional flag as a key of the entry; the backend's null (an absent optional) is left out.
const given = (key: string, isEnabled: boolean | null | undefined): Record<string, boolean> =>
  isEnabled === null || isEnabled === undefined ? {} : { [key]: isEnabled };

function readGoogleMethod(method: GooglePayAllowedPaymentMethodWire): GooglePayMethod {
  const { parameters, tokenization_specification: tokenization } = method;
  const tokenizationParameters: Record<string, string> = {};
  for (const [from, to] of TOKENIZATION_PARAMETERS) {
    const value = tokenization.parameters[from];
    if (value !== null && value !== undefined) tokenizationParameters[to] = value;
  }
  return {
    type: method.type,
    allowedAuthMethods: parameters.allowed_auth_methods,
    allowedCardNetworks: parameters.allowed_card_networks,
    ...given("billingAddressRequired", parameters.billing_address_required),
    ...given("assuranceDetailsRequired", parameters.assurance_details_required),
    ...given("allowCreditCards", parameters.allow_credit_cards),
    isBillingPhoneRequired: parameters.billing_address_parameters?.phone_number_required === true,
    tokenizationType: tokenization.type,
    tokenizationParameters,
  };
}

export function readGooglePay(
  raw: unknown,
  report: ContractReporter,
): EntryReading<GooglePaySessionTokenEntry> {
  const marker = googlePayThirdPartySchema.safeParse(raw);
  if (marker.success && marker.data.delayed_session_token) {
    return unavailable("google_pay", "delayed_session", marker.data.connector);
  }
  const parsed = googlePaySchema.safeParse(raw);
  if (!parsed.success) {
    reportSchemaMismatch(report, "sessionTokens", parsed.error, ENTRIES_PATH);
    return undefined;
  }
  const { data } = parsed;
  const flow = readFlow(data.sdk_next_action, report);
  if (!isFlow(flow)) return unavailable("google_pay", flow, data.connector);
  const { merchant_id: merchantId, merchant_name: merchantName } = data.merchant_info;
  const transaction = data.transaction_info;
  return {
    entry: {
      wallet: "google_pay",
      connector: data.connector,
      flow,
      sheet: {
        merchantName,
        ...(merchantId && { merchantId }),
        isShippingAddressRequired: data.shipping_address_required,
        isShippingPhoneRequired: data.shipping_address_parameters.phone_number_required,
        isEmailRequired: data.email_required,
        allowedPaymentMethods: data.allowed_payment_methods.map(readGoogleMethod),
        countryCode: transaction.country_code,
        currencyCode: transaction.currency_code,
        totalPrice: transaction.total_price,
      },
    },
  };
}
