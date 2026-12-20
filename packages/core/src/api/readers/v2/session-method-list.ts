// Wire-to-domain reader for the v2 payment-method session's list: the methods the session can save and the fields each
// connector entry asks for. An allowlist: the customer's saved methods (`customer_payment_methods`: tokens and card
// summaries) are never read.
import * as z from "zod/mini";

import type { PaymentMethodSessionListWire } from "../../wire/v2-payment-method-sessions.js";
import { type ContractReporter, reportSchemaMismatch } from "../../tolerant.js";

const requiredFieldSchema = z.object({
  required_field: z.string(),
  display_name: z.string(),
  field_type: z.unknown(),
});

// Also exported into contract-manifest.json.
export const sessionMethodListSchema: z.ZodMiniType<PaymentMethodSessionListWire> = z.object({
  payment_methods_enabled: z.array(
    z.object({
      payment_method_type: z.string(),
      payment_method_subtype: z.string(),
      required_fields: z.array(requiredFieldSchema),
      customer_acceptance_support: z.string(),
    }),
  ),
});

export interface SessionRequiredField {
  // A write path into the confirm body (`payment_method_data.billing.address.line1`).
  readonly path: string;
  readonly displayName: string;
  // The backend's field type, a string or an object with options; the v2 form source reads it.
  readonly fieldType: unknown;
}

// One entry per connector and method: two card connectors give two `card`/`credit` entries (the list does not merge them).
export interface SessionListedMethod {
  readonly type: string;
  readonly subtype: string;
  readonly requiredFields: readonly SessionRequiredField[];
}

export interface SessionMethodList {
  readonly methods: readonly SessionListedMethod[];
}

// Returns undefined (and reports) when the response is unusable.
export function readSessionMethodList(
  body: unknown,
  report: ContractReporter,
): SessionMethodList | undefined {
  const parsed = sessionMethodListSchema.safeParse(body);
  if (!parsed.success) {
    reportSchemaMismatch(report, "listPaymentMethodSessionMethods", parsed.error);
    return undefined;
  }
  return {
    methods: parsed.data.payment_methods_enabled.map((method) => ({
      type: method.payment_method_type,
      subtype: method.payment_method_subtype,
      requiredFields: method.required_fields.map((field) => ({
        path: field.required_field,
        displayName: field.display_name,
        fieldType: field.field_type,
      })),
    })),
  };
}
