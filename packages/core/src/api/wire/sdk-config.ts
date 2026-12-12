// Hand-written wire type for E2, the SDK config (`GET /v1/sdk/configs/{platform}/sdk_config.json`).
// Not spec-checked: the route is absent from the pinned spec (doc 10 B11). Verified by hand against the
// backend's `superposition_sdk_config.rs` at tag 2026.12.04.0 and the recorded fixtures.
export interface SdkConfigWire {
  readonly raw_configs: SdkRawConfigsWire;
  // `resolved_configs` is always null today and is not read.
  // `connector` is a list; the four ids are context dimensions for the form engine and are never logged.
  readonly context_used?: SdkContextUsedWire | null | undefined;
  readonly payment_methods?: readonly unknown[] | null | undefined;
  readonly account_config?:
    { readonly profile?: SdkAccountProfileWire | null | undefined } | null | undefined;
}

export interface SdkContextUsedWire {
  readonly connector?: readonly string[] | null | undefined;
  readonly profile_id?: string | null | undefined;
  readonly processor_merchant_id?: string | null | undefined;
  readonly organization_id?: string | null | undefined;
  readonly provider_merchant_id?: string | null | undefined;
}

export interface SdkRawConfigsWire {
  readonly contexts: readonly unknown[];
  readonly overrides: Readonly<Record<string, unknown>>;
  readonly default_configs: Readonly<Record<string, unknown>>;
  readonly dimensions?: Readonly<Record<string, unknown>> | null | undefined;
}

export interface SdkAccountProfileWire {
  readonly collect_shipping_details_from_wallet_connector?: boolean | null | undefined;
  readonly collect_billing_details_from_wallet_connector?: boolean | null | undefined;
  readonly always_collect_billing_details_from_wallet_connector?: boolean | null | undefined;
  readonly always_collect_shipping_details_from_wallet_connector?: boolean | null | undefined;
  // `tokenize` or `skip`; read as a string so a new value does not fail the whole config.
  readonly vaulting_action?: string | null | undefined;
}

// One item of `payment_methods`, read item by item.
export interface SdkPaymentMethodWire {
  readonly payment_method: string;
  readonly payment_method_types: readonly SdkPaymentMethodTypeWire[];
}

export interface SdkPaymentMethodTypeWire {
  readonly payment_method_type: string;
  readonly payment_method_criteria?: string | null | undefined;
  readonly criteria_rules?: readonly SdkCriteriaRuleWire[] | null | undefined;
}

export interface SdkCriteriaRuleWire {
  readonly criteria_value: string;
  readonly eligible_connectors: readonly string[];
}

export type SdkConfigNotInSpec = never;
