// Wire-to-domain readers for E3 (wallet session tokens) and E9 (post session tokens).
// E3 entries are read one by one, tagged by `wallet_name`: a malformed or unknown entry is reported and dropped and never
// poisons the others. Keys inside an entry stay as the backend sent them.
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

const SESSION_TOKEN_WALLETS = ["apple_pay", "google_pay", "paypal"] as const;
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

// What the SDK can run after the entry: `confirm` for Apple Pay and Google Pay, `post_session_tokens` (E9) for PayPal.
const USABLE_NEXT_ACTIONS = ["confirm", "post_session_tokens"] as const;
type SessionTokenNextAction = (typeof USABLE_NEXT_ACTIONS)[number];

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
  readonly nextAction: SessionTokenNextAction;
}

export interface ApplePaySessionTokenEntry extends SessionTokenEntryBase {
  readonly wallet: "apple_pay";
  // Apple's merchant session as sent, for `completeMerchantValidation`.
  readonly merchantSession: Readonly<Record<string, unknown>>;
  readonly paymentRequest: ApplePayPaymentRequestWire;
}

export interface GooglePaySessionTokenEntry extends SessionTokenEntryBase {
  readonly wallet: "google_pay";
  // The sheet configuration as sent (snake_case; Google's API wants camelCase, converted where the request is built).
  readonly sheet: GooglePaySheetWire;
}

// The Google Pay fields a sheet is built from; `connector`, the next action and any secrets are not part of it.
export type GooglePaySheetWire = Pick<
  GooglePaySessionTokenWire,
  | "merchant_info"
  | "shipping_address_required"
  | "email_required"
  | "shipping_address_parameters"
  | "allowed_payment_methods"
  | "transaction_info"
>;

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

// A usable next action, or the reason there is none. An unknown action is reported, a known one (`eligibility_check`, `deny`) is not.
function readNextAction(
  { next_action: action }: SdkNextActionWire,
  report: ContractReporter,
): SessionTokenNextAction | SessionTokenUnavailableReason {
  if (typeof action !== "string") return "denied";
  if (action === "eligibility_check") return "eligibility_check";
  return readEnum<SessionTokenNextAction, SessionTokenUnavailableReason>(
    action,
    USABLE_NEXT_ACTIONS,
    {
      location: `${ENTRIES_PATH}sdk_next_action.next_action`,
      fallback: "unsupported_next_action",
      report,
    },
  );
}

const isNextAction = (
  value: SessionTokenNextAction | SessionTokenUnavailableReason,
): value is SessionTokenNextAction => (USABLE_NEXT_ACTIONS as readonly string[]).includes(value);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readApplePay(raw: unknown, report: ContractReporter): EntryReading {
  const parsed = applePaySchema.safeParse(raw);
  if (!parsed.success) {
    reportSchemaMismatch(report, "sessionTokens", parsed.error, ENTRIES_PATH);
    return undefined;
  }
  const { connector, delayed_session_token: isDelayed, session_token_data: session } = parsed.data;
  if (isDelayed) return unavailable("apple_pay", "delayed_session", connector);
  const nextAction = readNextAction(parsed.data.sdk_next_action, report);
  if (!isNextAction(nextAction)) return unavailable("apple_pay", nextAction, connector);
  // Absent, null or `{}` (the backend's empty session) all mean "no merchant session was created".
  if (!isRecord(session) || Object.keys(session).length === 0) {
    return unavailable("apple_pay", "no_session_token", connector);
  }
  if ("secrets" in session) return unavailable("apple_pay", "third_party_sdk", connector);
  const paymentRequest = parsed.data.payment_request_data;
  if (!paymentRequest) return unavailable("apple_pay", "incomplete", connector);
  return {
    entry: {
      wallet: "apple_pay",
      connector,
      nextAction,
      merchantSession: session,
      paymentRequest,
    },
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
  const nextAction = readNextAction(data.sdk_next_action, report);
  if (!isNextAction(nextAction)) return unavailable("google_pay", nextAction, data.connector);
  return {
    entry: {
      wallet: "google_pay",
      connector: data.connector,
      nextAction,
      sheet: {
        merchant_info: data.merchant_info,
        shipping_address_required: data.shipping_address_required,
        email_required: data.email_required,
        shipping_address_parameters: data.shipping_address_parameters,
        allowed_payment_methods: data.allowed_payment_methods,
        transaction_info: data.transaction_info,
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
  const nextAction = readNextAction(parsed.data.sdk_next_action, report);
  if (!isNextAction(nextAction)) return unavailable("paypal", nextAction, connector);
  if (clientId === "") return unavailable("paypal", "incomplete", connector);
  return {
    entry: {
      wallet: "paypal",
      connector,
      nextAction,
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
  // `next_action.next_action_data.next_action` as sent (`confirm` for PayPal), when the response carries one.
  readonly nextAction?: string;
  // The PayPal order id (`next_action.next_action_data.order_id`). SECURITY: never logged.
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
    ...(typeof data?.next_action === "string" && { nextAction: data.next_action }),
    ...(data?.order_id && { orderId: data.order_id }),
  };
}
