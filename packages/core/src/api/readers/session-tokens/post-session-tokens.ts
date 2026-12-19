// Wire-to-domain reader for E9 (post session tokens): the PayPal order id the page may go on to confirm with.
import * as z from "zod/mini";

import { PAYMENT_STATUSES, type PaymentStatus } from "../../../domain/payment-status.js";
import type { PaymentsPostSessionTokensResponseWire } from "../../wire/session-tokens.js";
import { type ContractReporter, readEnum, reportSchemaMismatch } from "../../tolerant.js";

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
