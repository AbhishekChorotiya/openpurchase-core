// Shared contracts of the form engine (docs 24 and 28). Types only: no runtime code, no DOM, no wire imports.
// The engine must not import `api`; `session/forms-engine.ts` adapts SdkConfig and the prefill holder to the
// structural inputs below.
import type { Sensitive } from "../lib/index.js";

/** Stable field id: the write path without `dynamic_fields.` and without a `payment_method_data.` card prefix, e.g. `billing.address.line1`. `email` is the canonical fan-out input. */
export type FieldId = string;

/** Kinds step 1 uses. Card, expiry, cvc and network kinds are excluded and never appear in a schema. */
export type FieldKind =
  "name" | "text" | "email" | "phone" | "phone_country_code" | "country" | "state" | "select";

/** Validation rule reference. Serializable; carries no values. */
export type RuleRef =
  | { readonly rule: "required" }
  | { readonly rule: "max_length"; readonly value: number }
  | { readonly rule: "regex"; readonly pattern: string }
  | { readonly rule: "email" }
  | { readonly rule: "phone" }
  | { readonly rule: "name" };

/** Atomic groups: any visible member shows the whole group (doc 24 §6). */
export type FieldGroup = "name" | "address" | "phone" | "shipping_address" | "shipping_phone";

interface FieldOption {
  readonly value: string;
  readonly label?: string;
}

/** Serializable field description. SECURITY: never contains a server-provided or user value. */
export interface FormField {
  readonly id: FieldId;
  readonly kind: FieldKind;
  readonly required: boolean;
  readonly label: { readonly key?: string; readonly text: string };
  readonly placeholder?: { readonly key?: string; readonly text: string };
  readonly options?: readonly FieldOption[];
  readonly autocomplete?: string;
  readonly maxLength?: number;
  readonly rules: readonly RuleRef[];
  /** Ids that receive this field's value too (email fan-out). */
  readonly composes?: readonly FieldId[];
  readonly group?: FieldGroup;
}

export interface FormSchema {
  readonly version: 1;
  /** SDK payment method type, e.g. `card`. */
  readonly paymentMethodType: string;
  readonly requiresSecureCardFields: boolean;
  /** Set when the country dimension changes the result. */
  readonly dependsOnCountry?: FieldId;
  readonly fields: readonly FormField[];
}

/** Where a field's value is written in the confirm body. Numeric segment = array index. */
export interface FieldTarget {
  readonly path: readonly (string | number)[];
}

/** SECURITY: the value is revealed only in `form-patch.ts` and `validate.ts`. */
export interface FormWrite {
  readonly path: readonly (string | number)[];
  readonly value: Sensitive<string>;
}

/** Counts only; never ids of the merchant, connectors or values. */
export interface FormDiagnostics {
  readonly unsupportedConditions: number;
  readonly nonRegularDimensions: number;
  readonly unknownRules: number;
  readonly unknownKinds: number;
  readonly rejectedTargets: number;
  readonly droppedRegexes: number;
  readonly optionsConflicts: number;
  readonly droppedCountries: number;
}

/** Engine-internal result. Never serialized, logged, snapshotted or sent over a link. */
export interface CompiledForm {
  /** Visible fields only. */
  readonly schema: FormSchema;
  /** Prefilled values that stay hidden. SECURITY: sensitive. */
  readonly implicit: Sensitive<Readonly<Record<FieldId, string>>>;
  /** Required, visible fields without a value yet. */
  readonly missing: readonly FieldId[];
  readonly targets: ReadonlyMap<FieldId, readonly FieldTarget[]>;
  readonly diagnostics: FormDiagnostics;
}

export interface FormRequest {
  /** SDK payment method type; `card` in step 1. */
  readonly paymentMethod: string;
  /** ISO 3166-1 alpha-2 as typed or prefilled; normalised by the engine. */
  readonly billingCountry?: Sensitive<string> | undefined;
  /** `mandate` for setup and payment-and-save, else `non_mandate`. */
  readonly mandateType: "mandate" | "non_mandate";
  readonly values?: Sensitive<Readonly<Record<FieldId, string>>> | undefined;
  /** Later: force the billing address block. Internal, no public API yet. */
  readonly forceBillingAddress?: boolean | undefined;
}

export interface FormError {
  readonly field: FieldId;
  readonly code: "field_required" | "field_invalid";
  /** Rule id only, never a pattern or value. */
  readonly rule?: string;
}

// ---- Structural inputs (no `api` import) ----

export type ConditionScalar = string | boolean | number;

export interface RawCacContext {
  readonly id: string;
  readonly condition: Readonly<Record<string, unknown>>;
  readonly priority: number;
  readonly override_with_keys: readonly string[];
}

/** Superposition `raw_configs` as the engine reads it. SECURITY: sensitive, stays in the controller. */
export interface RawCacConfig {
  readonly contexts: readonly RawCacContext[];
  readonly overrides: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly default_configs: Readonly<Record<string, unknown>>;
  /** Dimension name -> allowed values (only `country` is read). */
  readonly dimensionEnums: Readonly<Record<string, readonly string[]>>;
}

/** Identifiers from `context_used`, used as context dimensions. SECURITY: never logged. */
export interface RawCacIds {
  readonly profile_id?: string;
  readonly processor_merchant_id?: string;
  readonly organization_id?: string;
  readonly provider_merchant_id?: string;
}

/** One eligible (payment method type, connector) pair from E2 filtered by E1 networks of that wire type. */
export interface ConnectorPair {
  /** Backend casing: `Credit` or `Debit` in step 1. */
  readonly paymentMethodType: string;
  /** Lowercase connector name. */
  readonly connector: string;
}

export interface ConnectorRules {
  readonly raw: RawCacConfig;
  readonly ids: RawCacIds;
  readonly profile: {
    readonly alwaysCollectBillingFromWallet: boolean;
    readonly alwaysCollectShippingFromWallet: boolean;
  };
  readonly currency?: string | undefined;
  readonly pairs: readonly ConnectorPair[];
}

/** Read-only view of E1 intent prefill: dotted path to non-empty string. SECURITY: values are sensitive. */
export interface PrefillSource {
  get(path: string): Sensitive<string> | undefined;
  /** True when the intent already carries a root email (root `email` target allowlist rule). */
  has(path: string): boolean;
}
