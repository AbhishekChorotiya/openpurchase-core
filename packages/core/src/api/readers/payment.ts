// Wire-to-domain reader for E4 confirm and E5 retrieve: the payment update.
import * as z from "zod/mini";

import { PAYMENT_STATUSES, type PaymentStatus } from "../../domain/payment-status.js";
import type { EndpointId } from "../endpoints/endpoints.js";
import type { PaymentsResponseWire } from "../wire/payments.js";
import { type ContractReporter, readEnum, reportSchemaMismatch } from "../tolerant.js";
import { type NextAction, readNextAction } from "./next-action.js";

// Also exported into contract-manifest.json.
export const paymentSchema: z.ZodMiniType<PaymentsResponseWire> = z.object({
  payment_id: z.string(),
  status: z.string(),
  amount: z.number(),
  // `catch`: a malformed total never fails the response, it is just left out of the update.
  net_amount: z.catch(z.optional(z.number()), undefined),
  shipping_cost: z.catch(z.nullish(z.number()), undefined),
  order_tax_amount: z.catch(z.nullish(z.number()), undefined),
  surcharge_details: z.catch(
    z.nullish(z.looseObject({ surcharge_amount: z.number(), tax_amount: z.nullish(z.number()) })),
    undefined,
  ),
  currency: z.string(),
  // `catch`: informational only, a malformed value is left out rather than failing the payment.
  payment_method: z.catch(z.nullish(z.string()), undefined),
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
  // The charge total the backend computed (minor units): `amount` plus shipping, order tax and surcharge. Each is absent
  // when the backend sent nothing usable (null, a fraction, a negative number); nothing reads them yet.
  readonly netAmount?: number;
  readonly shippingCost?: number;
  readonly orderTaxAmount?: number;
  readonly surchargeAmount?: number;
  readonly surchargeTaxAmount?: number;
  // The backend `payment_method` (`card`, `wallet`, ...), when the response names it.
  readonly paymentMethod?: string;
  readonly declineCode?: string;
  readonly declineMessage?: string;
  readonly nextAction?: NextAction;
  // Present (true) only when the merchant's server allows a redirect page to load in a frame.
  readonly isIframeRedirectionEnabled?: boolean;
}

const isMinorUnits = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined && Number.isSafeInteger(value) && value >= 0;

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
    ...(isMinorUnits(payment.net_amount) && { netAmount: payment.net_amount }),
    ...(isMinorUnits(payment.shipping_cost) && { shippingCost: payment.shipping_cost }),
    ...(isMinorUnits(payment.order_tax_amount) && { orderTaxAmount: payment.order_tax_amount }),
    ...(isMinorUnits(payment.surcharge_details?.surcharge_amount) && {
      surchargeAmount: payment.surcharge_details.surcharge_amount,
    }),
    ...(isMinorUnits(payment.surcharge_details?.tax_amount) && {
      surchargeTaxAmount: payment.surcharge_details.tax_amount,
    }),
    ...(payment.payment_method && { paymentMethod: payment.payment_method }),
    ...(payment.unified_code && { declineCode: payment.unified_code }),
    ...(payment.unified_message && { declineMessage: payment.unified_message }),
    ...(payment.next_action && { nextAction: readNextAction(payment.next_action) }),
    ...(payment.is_iframe_redirection_enabled === true && { isIframeRedirectionEnabled: true }),
  };
}
