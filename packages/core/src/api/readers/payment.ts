// Wire-to-domain reader for E4 confirm and E5 retrieve: the payment update.
import * as z from "zod";

import { PAYMENT_STATUSES, type PaymentStatus } from "../../domain/index.js";
import type { EndpointId } from "../http/endpoints.js";
import type { NextActionPayloadWire, PaymentsResponseWire } from "../wire/index.js";
import { type ContractReporter, issuePath, readEnum } from "./tolerant.js";

// Also exported into contract-manifest.json.
export const paymentSchema: z.ZodType<PaymentsResponseWire> = z.object({
  payment_id: z.string(),
  status: z.string(),
  amount: z.number(),
  currency: z.string(),
  unified_code: z.string().nullish(),
  unified_message: z.string().nullish(),
  next_action: z.looseObject({ type: z.string() }).nullish(),
  is_iframe_redirection_enabled: z.boolean().nullish(),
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

type NextActionPayload = NextActionPayloadWire & { readonly type: string };

// Returns undefined (and reports) when the response is unusable.
export function readPayment(
  body: unknown,
  endpoint: EndpointId,
  report: ContractReporter,
): PaymentUpdate | undefined {
  const parsed = paymentSchema.safeParse(body);
  if (!parsed.success) {
    report({ kind: "schema_mismatch", endpoint, path: issuePath(parsed.error) });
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
