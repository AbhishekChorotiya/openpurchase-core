// Apple Pay's entry of E3: the sheet, the merchant session and the reader.
import * as z from "zod/mini";

import type {
  ApplePayPaymentRequestWire,
  ApplePaySessionTokenWire,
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

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Only here is a merchant session made: a non-empty object without `secrets` (a third-party SDK's), which `readApplePay` checks.
const isMerchantSession = (value: unknown): value is AppleMerchantSession =>
  isRecord(value) && Object.keys(value).length > 0 && !("secrets" in value);

export function readApplePay(
  raw: unknown,
  report: ContractReporter,
): EntryReading<ApplePaySessionTokenEntry> {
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
