// Wire-to-domain reader for the v2 payment-method session (retrieve and confirm return the same schema): its expiry, its
// storage and the tokens it holds. Nothing else of the response is read.
import * as z from "zod/mini";

import type { PaymentMethodSessionWire } from "../../wire/v2-payment-method-sessions.js";
import { readTimestamp } from "../../timestamp.js";
import { type ContractReporter, readEnum, reportSchemaMismatch } from "../../tolerant.js";

const cardSummarySchema = z.object({
  last4_digits: z.nullish(z.string()),
  expiry_month: z.nullish(z.string()),
  expiry_year: z.nullish(z.string()),
  card_network: z.nullish(z.string()),
});

// Also exported into contract-manifest.json. Every field not named here (the holder name, ISIN and fingerprint of the card,
// the stored CVC, the customer's saved methods, the client secret) is dropped by the parse.
export const paymentMethodSessionSchema: z.ZodMiniType<PaymentMethodSessionWire> = z.object({
  id: z.string(),
  expires_at: z.string(),
  storage_type: z.string(),
  associated_payment_methods: z.nullish(
    z.array(z.object({ payment_method_token: z.object({ type: z.string(), data: z.string() }) })),
  ),
  payment_method_data: z.nullish(z.object({ card: z.optional(cardSummarySchema) })),
  next_action: z.optional(z.unknown()),
  authentication_details: z.nullish(z.object({ status: z.string() })),
});

const SESSION_STORAGES = ["persistent", "volatile"] as const;

// Whether the saved method outlives the session. A value this SDK does not know reads as `volatile`: the method is not
// promised to be kept.
export type SessionStorage = (typeof SESSION_STORAGES)[number];

export interface PaymentMethodSessionState {
  // ISO 8601 UTC.
  readonly expiresAt: string;
  readonly storage: SessionStorage;
  // The payment-method tokens the session holds, oldest first. Only a lost tokenize answer reads them; never read at load,
  // where a concurrent list call rewrites them.
  readonly tokens: readonly string[];
}

// The parsed, checked response: what `readPaymentMethodSession` and the tokenize reader both start from.
export type PaymentMethodSessionResponse = z.output<typeof paymentMethodSessionSchema>;

// Returns undefined (and reports) when the response is unusable.
export function readPaymentMethodSession(
  body: unknown,
  report: ContractReporter,
): PaymentMethodSessionState | undefined {
  const response = parsePaymentMethodSession(body, "retrievePaymentMethodSession", report);
  if (response === undefined) return undefined;
  const expiresAt = readTimestamp(response.expires_at);
  if (expiresAt === undefined) {
    report({
      kind: "schema_mismatch",
      endpoint: "retrievePaymentMethodSession",
      path: "expires_at",
    });
    return undefined;
  }
  return {
    expiresAt,
    storage: readStorage(response.storage_type, report),
    tokens: (response.associated_payment_methods ?? []).map(
      (entry) => entry.payment_method_token.data,
    ),
  };
}

export function parsePaymentMethodSession(
  body: unknown,
  endpoint: "retrievePaymentMethodSession" | "confirmPaymentMethodSession",
  report: ContractReporter,
): PaymentMethodSessionResponse | undefined {
  const parsed = paymentMethodSessionSchema.safeParse(body);
  if (parsed.success) return parsed.data;
  reportSchemaMismatch(report, endpoint, parsed.error);
  return undefined;
}

export function readStorage(value: string, report: ContractReporter): SessionStorage {
  return readEnum(value, SESSION_STORAGES, {
    location: "storage_type",
    fallback: "volatile",
    report,
  });
}
