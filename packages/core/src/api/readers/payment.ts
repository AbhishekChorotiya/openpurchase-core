// Wire-to-domain reader for E4 confirm and E5 retrieve: the payment update.
import * as z from "zod/mini";

import type { NextActionType } from "../../domain/next-action-type.js";
import { PAYMENT_STATUSES, type PaymentStatus } from "../../domain/payment-status.js";
import type { EndpointId } from "../http/endpoints.js";
import type {
  NextActionPayloadWire,
  NextActionTypeWire,
  PaymentsResponseWire,
} from "../wire/payments.js";
import { type ContractReporter, readEnum, reportSchemaMismatch } from "./tolerant.js";

// Also exported into contract-manifest.json.
export const paymentSchema: z.ZodMiniType<PaymentsResponseWire> = z.object({
  payment_id: z.string(),
  status: z.string(),
  amount: z.number(),
  currency: z.string(),
  unified_code: z.nullish(z.string()),
  unified_message: z.nullish(z.string()),
  next_action: z.nullish(z.looseObject({ type: z.string() })),
  is_iframe_redirection_enabled: z.nullish(z.boolean()),
});

export interface PaymentUpdate {
  readonly status: PaymentStatus;
  // Minor units.
  readonly amount: number;
  readonly currency: string;
  readonly declineCode?: string;
  readonly declineMessage?: string;
  // The payload as sent; resolvers check the fields of the `type` they handle.
  readonly nextAction?: NextActionPayload;
  // Present (true) only when the merchant's server allows a redirect page to load in a frame.
  readonly isIframeRedirectionEnabled?: boolean;
}

// Compile-time check: the domain's next-action types equal the wire's, in both directions (a mismatch makes `type` below `never`).
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

type NextActionPayload = NextActionPayloadWire & {
  readonly type: Same<NextActionType, NextActionTypeWire> extends true ? string : never;
};

// Returns undefined (and reports) when the response is unusable.
export function readPayment(
  body: unknown,
  endpoint: EndpointId,
  report: ContractReporter,
): PaymentUpdate | undefined {
  const parsed = paymentSchema.safeParse(body);
  if (!parsed.success) {
    reportSchemaMismatch(report, endpoint, parsed.error);
    return undefined;
  }
  const payment = parsed.data;
  return {
    status: readEnum(payment.status, PAYMENT_STATUSES, {
      location: "status",
      fallback: "processing",
      report,
    }),
    amount: payment.amount,
    currency: payment.currency,
    ...(payment.unified_code && { declineCode: payment.unified_code }),
    ...(payment.unified_message && { declineMessage: payment.unified_message }),
    ...(payment.next_action && { nextAction: payment.next_action }),
    ...(payment.is_iframe_redirection_enabled === true && { isIframeRedirectionEnabled: true }),
  };
}
