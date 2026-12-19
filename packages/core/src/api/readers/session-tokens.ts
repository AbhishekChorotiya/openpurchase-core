// Wire-to-domain readers for E3 (wallet session tokens) and E9 (post session tokens).
// E3 entries are read one by one, tagged by `wallet_name`: a malformed or unknown entry is reported and dropped and never
// poisons the others. An entry leaves this module as an SDK type (camelCase, the SDK's own values): nothing after it reads a
// backend key or a backend string, and an entry the sheet cannot run from is `unavailable` here, not later.
import * as z from "zod/mini";

import { PAYMENT_STATUSES, type PaymentStatus } from "../../domain/payment-status.js";
import type {
  ApplePayPaymentRequestWire,
  ApplePaySessionTokenWire,
  GooglePayAllowedPaymentMethodWire,
  GooglePayThirdPartyTokenWire,
  GooglePaySessionTokenWire,
  PaymentsPostSessionTokensResponseWire,
  PaymentsSessionResponseWire,
  PaypalSessionTokenWire,
  SdkNextActionWire,
} from "../wire/session-tokens.js";
import { type ContractReporter, readEnum, reportSchemaMismatch } from "../tolerant.js";

// A profile has a handful of connectors; the cap bounds a hostile or broken response.
export const MAX_SESSION_TOKEN_ENTRIES = 32;
const ENTRIES_PATH = "session_token[].";

// The wallets of the SDK: the one roster of core. Every other list of wallets (the adapters, the method rows, the public type) is keyed by it or checked against it in `wallet-roster.test.ts`.
export const SESSION_TOKEN_WALLETS = ["apple_pay", "google_pay", "paypal"] as const;
export type SessionTokenWallet = (typeof SESSION_TOKEN_WALLETS)[number];

// Wallet names the backend defines but this SDK does not support: dropped without a report, since they are not drift.
const KNOWN_UNSUPPORTED_WALLETS: readonly string[] = [
  "samsung_pay",
  "klarna",
  "open_banking",
  "paze",
  "click_to_pay",
  "amazon_pay",
];

// What the button does after the entry: `direct` hands the sheet's token to the confirm (Apple Pay, Google Pay), `order` first
// creates an order (E9, PayPal). The backend names them `confirm` and `post_session_tokens`.
export type SessionTokenFlow = "direct" | "order";
const USABLE_NEXT_ACTIONS = ["confirm", "post_session_tokens"] as const;
type UsableNextAction = (typeof USABLE_NEXT_ACTIONS)[number];
const FLOW_BY_NEXT_ACTION: Readonly<Record<UsableNextAction, SessionTokenFlow>> = {
  confirm: "direct",
  post_session_tokens: "order",
};

// Why a wallet cannot run from this response. All are values, never errors.
export type SessionTokenUnavailableReason =
  // The backend sent `no_session_token_received`, or an Apple Pay entry without a merchant session.
  | "no_session_token"
  // `trustpay` and `payme` drive their own SDK later (`delayed_session_token`).
  | "delayed_session"
  | "eligibility_check"
  | "denied"
  | "third_party_sdk"
  // An entry the backend sent without data the sheet needs.
  | "incomplete"
  | "unsupported_next_action";

interface SessionTokenEntryBase {
  // The connector the token was created for; the confirm must name it (the token only works there).
  readonly connector: string;
  readonly flow: SessionTokenFlow;
}

declare const merchantSessionBrand: unique symbol;

/**
 * Apple's merchant session, a vendor blob the backend passes through and the wallet page hands to
 * `completeMerchantValidation` unread: only this reader makes one.
 */
export type AppleMerchantSession = Readonly<Record<string, unknown>> & {
  readonly [merchantSessionBrand]: true;
};

// The Apple Pay sheet as E3 describes it.
export interface ApplePaySheet {
  readonly countryCode: string;
  readonly currencyCode: string;
  // The merchant's name; Apple shows it as "Pay <label>". May be empty.
  readonly totalLabel: string;
  // Major-unit string, e.g. "65.40".
  readonly totalAmount: string;
  readonly merchantCapabilities: readonly string[];
  // Never empty: an entry without networks is `incomplete`.
  readonly supportedNetworks: readonly string[];
  // Apple's own contact field names, as the backend flags them.
  readonly requiredBillingContactFields: readonly string[];
  readonly requiredShippingContactFields: readonly string[];
  // A recurring request needs a newer session version and its own sheet items, which the SDK does not model.
  readonly isRecurring: boolean;
}

export interface ApplePaySessionTokenEntry extends SessionTokenEntryBase {
  readonly wallet: "apple_pay";
  readonly merchantSession: AppleMerchantSession;
  readonly sheet: ApplePaySheet;
}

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

export interface PaypalSessionTokenEntry extends SessionTokenEntryBase {
  readonly wallet: "paypal";
  // The PayPal client id (the backend calls it `session_token`); a public value, not a token.
  readonly clientId: string;
  readonly currency?: string;
  readonly intent?: string;
}

export type SessionTokenEntry =
  ApplePaySessionTokenEntry | GooglePaySessionTokenEntry | PaypalSessionTokenEntry;

export interface UnavailableSessionToken {
  // Absent for `no_session_token_received`, which names no wallet.
  readonly wallet?: SessionTokenWallet;
  readonly connector?: string;
  readonly reason: SessionTokenUnavailableReason;
}

export interface SessionTokens {
  // One entry per (wallet, connector), sorted by connector name then wallet so the choice never depends on response order.
  readonly entries: readonly SessionTokenEntry[];
  readonly unavailable: readonly UnavailableSessionToken[];
}

const sdkNextActionSchema: z.ZodMiniType<SdkNextActionWire> = z.object({
  next_action: z.union([
    z.string(),
    z.object({
      deny: z.object({ message: z.string(), code: z.nullish(z.string()) }),
    }),
  ]),
  should_block_confirm: z.nullish(z.boolean()),
});

// Also exported into contract-manifest.json. The entries are read one by one, so only the array is checked here.
export const sessionTokensSchema: z.ZodMiniType<PaymentsSessionResponseWire> = z.object({
  payment_id: z.string(),
  session_token: z.array(z.unknown()),
});

const tagSchema = z.object({ wallet_name: z.string() });

const applePayRequestSchema: z.ZodMiniType<ApplePayPaymentRequestWire> = z.looseObject({
  country_code: z.string(),
  currency_code: z.string(),
  total: z.looseObject({
    label: z.string(),
    type: z.nullish(z.string()),
    amount: z.string(),
  }),
  merchant_capabilities: z.nullish(z.array(z.string())),
  supported_networks: z.nullish(z.array(z.string())),
  merchant_identifier: z.nullish(z.string()),
  required_billing_contact_fields: z.nullish(z.array(z.string())),
  required_shipping_contact_fields: z.nullish(z.array(z.string())),
  recurring_payment_request: z.optional(z.unknown()),
});

const applePaySchema: z.ZodMiniType<ApplePaySessionTokenWire> = z.object({
  session_token_data: z.optional(z.unknown()),
  payment_request_data: z.nullish(applePayRequestSchema),
  connector: z.string(),
  delayed_session_token: z.boolean(),
  sdk_next_action: sdkNextActionSchema,
});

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

const paypalSchema: z.ZodMiniType<PaypalSessionTokenWire> = z.object({
  connector: z.string(),
  session_token: z.string(),
  sdk_next_action: sdkNextActionSchema,
  currency: z.nullish(z.string()),
  intent: z.nullish(z.string()),
});

type EntryReading =
  | { readonly entry: SessionTokenEntry }
  | { readonly unavailable: UnavailableSessionToken }
  // Malformed: already reported, dropped.
  | undefined;

const unavailable = (
  wallet: SessionTokenWallet | undefined,
  reason: SessionTokenUnavailableReason,
  connector?: string,
): EntryReading => ({
  unavailable: {
    ...(wallet !== undefined && { wallet }),
    ...(connector !== undefined && { connector }),
    reason,
  },
});

// A usable flow, or the reason there is none. An unknown action is reported, a known one (`eligibility_check`, `deny`) is not.
function readFlow(
  { next_action: action }: SdkNextActionWire,
  report: ContractReporter,
): SessionTokenFlow | SessionTokenUnavailableReason {
  if (typeof action !== "string") return "denied";
  if (action === "eligibility_check") return "eligibility_check";
  const next = readEnum<UsableNextAction, SessionTokenUnavailableReason>(
    action,
    USABLE_NEXT_ACTIONS,
    {
      location: `${ENTRIES_PATH}sdk_next_action.next_action`,
      fallback: "unsupported_next_action",
      report,
    },
  );
  return isNextAction(next) ? FLOW_BY_NEXT_ACTION[next] : next;
}

const isNextAction = (
  value: UsableNextAction | SessionTokenUnavailableReason,
): value is UsableNextAction => (USABLE_NEXT_ACTIONS as readonly string[]).includes(value);

const isFlow = (
  value: SessionTokenFlow | SessionTokenUnavailableReason,
): value is SessionTokenFlow => value === "direct" || value === "order";

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Only here is a merchant session made: a non-empty object without `secrets` (a third-party SDK's), which `readApplePay` checks.
const isMerchantSession = (value: unknown): value is AppleMerchantSession =>
  isRecord(value) && Object.keys(value).length > 0 && !("secrets" in value);

function readApplePay(raw: unknown, report: ContractReporter): EntryReading {
  const parsed = applePaySchema.safeParse(raw);
  if (!parsed.success) {
    reportSchemaMismatch(report, "sessionTokens", parsed.error, ENTRIES_PATH);
    return undefined;
  }
  const { connector, delayed_session_token: isDelayed, session_token_data: session } = parsed.data;
  if (isDelayed) return unavailable("apple_pay", "delayed_session", connector);
  const flow = readFlow(parsed.data.sdk_next_action, report);
  if (!isFlow(flow)) return unavailable("apple_pay", flow, connector);
  // Absent, null or `{}` (the backend's empty session) all mean "no merchant session was created".
  if (!isRecord(session) || Object.keys(session).length === 0) {
    return unavailable("apple_pay", "no_session_token", connector);
  }
  if (!isMerchantSession(session)) return unavailable("apple_pay", "third_party_sdk", connector);
  const request = parsed.data.payment_request_data;
  if (!request?.country_code || !request.supported_networks?.length) {
    return unavailable("apple_pay", "incomplete", connector);
  }
  return {
    entry: {
      wallet: "apple_pay",
      connector,
      flow,
      merchantSession: session,
      sheet: {
        countryCode: request.country_code,
        currencyCode: request.currency_code,
        totalLabel: request.total.label,
        totalAmount: request.total.amount,
        merchantCapabilities: request.merchant_capabilities ?? [],
        supportedNetworks: request.supported_networks,
        requiredBillingContactFields: request.required_billing_contact_fields ?? [],
        requiredShippingContactFields: request.required_shipping_contact_fields ?? [],
        isRecurring: request.recurring_payment_request != null,
      },
    },
  };
}

// Google's tokenization parameters by the key the backend sends and the key Google takes; a null is left out.
const TOKENIZATION_PARAMETERS = [
  ["gateway", "gateway"],
  ["gateway_merchant_id", "gatewayMerchantId"],
  ["stripe:version", "stripe:version"],
  ["stripe:publishableKey", "stripe:publishableKey"],
  ["protocol_version", "protocolVersion"],
] as const;

// An optional flag as a key of the entry; the backend's null (an absent optional) is left out.
const given = (key: string, value: boolean | null | undefined): Record<string, boolean> =>
  value === null || value === undefined ? {} : { [key]: value };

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

function readGooglePay(raw: unknown, report: ContractReporter): EntryReading {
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

function readPaypal(raw: unknown, report: ContractReporter): EntryReading {
  const parsed = paypalSchema.safeParse(raw);
  if (!parsed.success) {
    reportSchemaMismatch(report, "sessionTokens", parsed.error, ENTRIES_PATH);
    return undefined;
  }
  const { connector, session_token: clientId, currency, intent } = parsed.data;
  const flow = readFlow(parsed.data.sdk_next_action, report);
  if (!isFlow(flow)) return unavailable("paypal", flow, connector);
  if (clientId === "") return unavailable("paypal", "incomplete", connector);
  return {
    entry: {
      wallet: "paypal",
      connector,
      flow,
      clientId,
      ...(currency && { currency }),
      ...(intent && { intent }),
    },
  };
}

const WALLET_READERS: Readonly<
  Record<SessionTokenWallet, (raw: unknown, report: ContractReporter) => EntryReading>
> = { apple_pay: readApplePay, google_pay: readGooglePay, paypal: readPaypal };

const isWallet = (name: string): name is SessionTokenWallet =>
  (SESSION_TOKEN_WALLETS as readonly string[]).includes(name);

function readEntry(raw: unknown, report: ContractReporter): EntryReading {
  const tag = tagSchema.safeParse(raw);
  if (!tag.success) {
    reportSchemaMismatch(report, "sessionTokens", tag.error, ENTRIES_PATH);
    return undefined;
  }
  const name = tag.data.wallet_name;
  if (name === "no_session_token_received") return unavailable(undefined, "no_session_token");
  if (!isWallet(name)) {
    if (KNOWN_UNSUPPORTED_WALLETS.includes(name)) return undefined;
    // SECURITY: the value is the backend's wallet identifier, never customer data, so it is safe to report as is.
    report({ kind: "unknown_value", location: `${ENTRIES_PATH}wallet_name`, value: name });
    return undefined;
  }
  return WALLET_READERS[name](raw, report);
}

const compareText = (left: string | undefined, right: string | undefined): number => {
  const [a, b] = [left ?? "", right ?? ""];
  if (a === b) return 0;
  return a < b ? -1 : 1;
};

// Returns undefined (and reports) when the response has no usable envelope.
export function readSessionTokens(
  body: unknown,
  report: ContractReporter,
): SessionTokens | undefined {
  const parsed = sessionTokensSchema.safeParse(body);
  if (!parsed.success) {
    reportSchemaMismatch(report, "sessionTokens", parsed.error);
    return undefined;
  }
  const entries: SessionTokenEntry[] = [];
  const unavailableEntries: UnavailableSessionToken[] = [];
  for (const raw of parsed.data.session_token.slice(0, MAX_SESSION_TOKEN_ENTRIES)) {
    const reading = readEntry(raw, report);
    if (reading === undefined) continue;
    if ("entry" in reading) entries.push(reading.entry);
    else unavailableEntries.push(reading.unavailable);
  }
  return {
    entries: entries.sort(
      (a, b) => compareText(a.connector, b.connector) || compareText(a.wallet, b.wallet),
    ),
    unavailable: unavailableEntries.sort(
      (a, b) =>
        compareText(a.connector, b.connector) ||
        compareText(a.wallet, b.wallet) ||
        compareText(a.reason, b.reason),
    ),
  };
}

export interface PostSessionTokens {
  readonly status: PaymentStatus;
  // The PayPal order id, present only when the backend says the page may go on to confirm. SECURITY: never logged.
  readonly orderId?: string;
}

// Also exported into contract-manifest.json.
export const postSessionTokensSchema: z.ZodMiniType<PaymentsPostSessionTokensResponseWire> =
  z.object({
    payment_id: z.string(),
    status: z.string(),
    next_action: z.nullish(z.looseObject({ type: z.string() })),
  });

// The one payload shape E9 returns: `{ type: "invoke_sdk_client", next_action_data: { next_action, order_id } }`.
const invokeSdkClientSchema = z.object({
  next_action_data: z.object({
    next_action: z.nullish(z.unknown()),
    order_id: z.nullish(z.string()),
  }),
});

// Returns undefined (and reports) when the response is unusable.
export function readPostSessionTokens(
  body: unknown,
  report: ContractReporter,
): PostSessionTokens | undefined {
  const parsed = postSessionTokensSchema.safeParse(body);
  if (!parsed.success) {
    reportSchemaMismatch(report, "postSessionTokens", parsed.error);
    return undefined;
  }
  const status = readEnum<PaymentStatus, PaymentStatus>(parsed.data.status, PAYMENT_STATUSES, {
    location: "status",
    fallback: "processing",
    report,
  });
  const invoke =
    parsed.data.next_action?.type === "invoke_sdk_client"
      ? invokeSdkClientSchema.safeParse(parsed.data.next_action)
      : undefined;
  if (invoke && !invoke.success) {
    reportSchemaMismatch(report, "postSessionTokens", invoke.error, "next_action.");
    return undefined;
  }
  const data = invoke?.data.next_action_data;
  return {
    status,
    ...(data?.next_action === "confirm" && data.order_id && { orderId: data.order_id }),
  };
}
