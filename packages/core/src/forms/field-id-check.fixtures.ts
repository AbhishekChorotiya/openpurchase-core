/** A small recorded config: one billing field and one shipping field, both with a write path and no overrides. */
export function recordedConfig(
  defaults: Record<string, unknown>,
  overrides: Record<string, Record<string, unknown>> = {},
): unknown {
  return { status: 200, raw_configs: { default_configs: defaults, overrides } };
}

export const PINNED = {
  "billing.email": { path: "payment_method_data.billing.email", id: "billing.email" },
  "shipping.email": { path: "shipping.email", id: "shipping.email" },
};

export const UNCHANGED = {
  "dynamic_fields.billing.email._confirm_request_write_path": "payment_method_data.billing.email",
  "dynamic_fields.shipping.email._confirm_request_write_path": "shipping.email",
  "dynamic_fields.card.card_number._confirm_request_write_path":
    "payment_method_data.card.card_number",
  "dynamic_fields.billing.email.label": "Email",
};
