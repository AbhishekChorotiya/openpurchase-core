// Shared contracts of the form engine (docs 24 and 28). Types only: no runtime code, no DOM, no wire imports.
// The builder must not import `api` or a provider; `session/form-bridge/forms-engine.ts` adapts E1 and the provider to it.
import type { CardFunding } from "../domain/card/card-funding.js";
import type { ListedKind, MethodKind } from "../domain/payment.js";
import type { Sensitive } from "../lib/brand.js";
import type { SealedValue, SealedValues } from "./sealed.js";

/** Stable field id: the write path without `dynamic_fields.` and without a `payment_method_data.` card prefix, e.g. `billing.address.line1`. `email` is the canonical fan-out input. */
export type PlannedFieldId = string;

/** Kinds step 1 uses. Card, expiry, cvc and network kinds are excluded and never appear in a schema. */
export type FieldKind =
  | "name"
  | "text"
  | "email"
  | "phone"
  | "phone_country_code"
  | "country"
  | "state"
  | "select"
  | "date_of_birth"
  | "bank";

/** Validation rule reference. Serializable; carries no values. */
export type RuleRef =
  | { readonly rule: "required" }
  | { readonly rule: "max_length"; readonly value: number }
  | { readonly rule: "regex"; readonly pattern: string }
  | { readonly rule: "email" }
  | { readonly rule: "phone" }
  | { readonly rule: "name" }
  | { readonly rule: "date_of_birth" };

/** Atomic groups: any visible member shows the whole group (doc 24 §6). */
export type FieldGroup = "name" | "address" | "phone" | "shipping_address" | "shipping_phone";

/** Whose data a field collects. Decided once by the planner (`semantics.ts`); consumers filter on it and never test ids. */
export type FieldScope = "billing" | "shipping" | "other";

/** Config layout hint: fields with the same `row` share a line; `weight` (1 to 4) is the share of the line. */
export interface FieldLayout {
  readonly row: string;
  readonly weight: number;
}

interface FieldOption {
  readonly value: string;
  readonly label?: string;
}

/** Serializable field description. SECURITY: never contains a server-provided or user value. */
export interface PlannedField {
  readonly id: PlannedFieldId;
  readonly kind: FieldKind;
  readonly required: boolean;
  readonly label: { readonly key?: string; readonly text: string };
  readonly placeholder?: { readonly key?: string; readonly text: string };
  readonly options?: readonly FieldOption[];
  readonly autocomplete?: string;
  readonly maxLength?: number;
  readonly rules: readonly RuleRef[];
  /** Ids that receive this field's value too (email fan-out). */
  readonly composes?: readonly PlannedFieldId[];
  readonly group?: FieldGroup;
  readonly scope: FieldScope;
  readonly layout?: FieldLayout;
}

export interface CompiledFormSchema {
  readonly version: 1;
  /** SDK payment method type, e.g. `card`. */
  readonly paymentMethodType: string;
  readonly requiresCardFields: boolean;
  /** Set when the form has a visible country field or the provider reports that country changes its result. */
  readonly dependsOnCountry?: PlannedFieldId;
  readonly fields: readonly PlannedField[];
}

/** A method's evaluation-context values in the field config, copied from its registry row (never derived from a wire string). */
export interface MethodDimensions {
  /** The config's `payment_method` dimension value, e.g. `BankRedirect`. */
  readonly paymentMethod: string;
  /** The config's `payment_method_type` dimension value, e.g. `Ideal`; `undefined` when the config has none for the method. */
  readonly paymentMethodType: string | undefined;
}

/** Where a field's value is written in the confirm body. Numeric segment = array index. */
export interface FieldTarget {
  readonly path: readonly (string | number)[];
}

/** SECURITY: an opaque redacting holder; the value is revealed only in `form-patch.ts` (and the builder's validation). */
export interface FormWrite {
  readonly path: readonly (string | number)[];
  /** The field's kind: the confirm body normalises the value by it (trim, country uppercase, date of birth as ISO). */
  readonly kind: FieldKind;
  readonly value: SealedValue;
}

/** Counts only; never ids of the merchant, connectors or values. */
export interface FormDiagnostics {
  /** Targets refused by the write-path policy or malformed (builder and provider). */
  readonly rejectedTargets: number;
  /** Regex rules refused by the builder's guard (or by a provider that pre-checks). */
  readonly droppedRegexes: number;
  readonly optionsConflicts: number;
  /** Provider-specific counts by name (e.g. Superposition's `unsupportedConditions`); the builder never reads them. */
  readonly providerCounts: Readonly<Record<string, number>>;
}

/** Engine-internal result. Never serialized, logged, snapshotted or sent over a link. */
export interface CompiledForm {
  /** Visible fields only. */
  readonly schema: CompiledFormSchema;
  /** Prefilled values of hidden fields. SECURITY: opaque redacting holder. */
  readonly implicit: SealedValues;
  /** Prefilled values of visible fields (shown with the atomic group or rendered when prefilled). SECURITY: opaque. */
  readonly defaults: SealedValues;
  /** Required, visible fields without a typed value or default yet. */
  readonly missing: readonly PlannedFieldId[];
  readonly targets: ReadonlyMap<PlannedFieldId, readonly FieldTarget[]>;
  /** Kind of every planned input (hidden ones included), keyed like `targets`; values are normalised by kind. */
  readonly kinds: ReadonlyMap<PlannedFieldId, FieldKind>;
  readonly diagnostics: FormDiagnostics;
  /** Field ids (config keys, never values) whose every target the write-path policy refused; the engine logs them. */
  readonly rejectedIds: readonly PlannedFieldId[];
}

export interface FormRequest {
  /** SDK payment method type, e.g. `card` or `ideal`. */
  readonly paymentMethod: string;
  /** Backend `payment_method` of the method: with `paymentMethod` it is the registry key. */
  readonly category: string;
  /** ISO 3166-1 alpha-2 as typed or prefilled; normalised by the engine. */
  readonly billingCountry?: Sensitive<string> | undefined;
  /**
   * What the method is: the registry row is looked up by it with `(category, type)`, because those alone cannot tell
   * PayPal's redirect from its button. A listed method's kind comes from the payment list; `unsupported` has no form.
   */
  readonly kind: ListedKind;
  /** `mandate` for setup and payment-and-save, else `non_mandate`. */
  readonly mandateType: "mandate" | "non_mandate";
  readonly values?: Sensitive<Readonly<Record<PlannedFieldId, string>>> | undefined;
  /** Later: force the billing address block. Internal, no public API yet. */
  readonly shouldForceBillingAddress?: boolean | undefined;
}

export interface FormError {
  readonly field: PlannedFieldId;
  readonly code: "field_required" | "field_invalid";
  /** Rule id only, never a pattern or value. */
  readonly rule?: string;
}

// ---- Provider contract (doc 24, doc 28): the builder consumes FieldSpec[] and never imports a provider ----

/** Read-only view of E1 intent prefill: dotted path to non-empty string. SECURITY: values are sensitive. */
export interface PrefillSource {
  get(path: string): Sensitive<string> | undefined;
  /** True when the intent already carries a root email (root `email` target allowlist rule). */
  has(path: string): boolean;
}

/** E1 card networks per wire type, read before credit and debit are merged. `undefined`: the type is not offered. */
export interface CardNetworksByType {
  readonly credit?: readonly string[] | undefined;
  readonly debit?: readonly string[] | undefined;
}

/**
 * One required field of one provider answer, before the builder's semantics and plan. Provider-neutral: a provider
 * (Superposition today) fills it from its own config. SECURITY: carries config only, never user or prefill values.
 */
export interface FieldSpec {
  readonly id: PlannedFieldId;
  /** Where the value is written; the builder re-checks it against the write-path policy. */
  readonly target: FieldTarget;
  /** Dotted intent path the prefill reader looks up. */
  readonly prefillFrom?: string;
  readonly kind: FieldKind;
  readonly order: number;
  /** Deduplicated option values. */
  readonly options?: readonly string[];
  readonly shouldRenderWhenPrefilled: boolean;
  /** `required`, `max_length`, then at most one type rule. */
  readonly rules: readonly RuleRef[];
  readonly maxLength: number;
  readonly autocomplete?: string;
  readonly label: { readonly key?: string; readonly text: string };
  readonly placeholder?: { readonly key?: string; readonly text: string };
  readonly layout?: FieldLayout;
}

/** What a provider needs to answer; provider-neutral data derived from E1 and the engine's inputs. */
export interface FieldConfigRequest {
  /** SDK payment method type, e.g. `card` or `ideal`. */
  readonly paymentMethod: string;
  /** Backend `payment_method` of the method: with `paymentMethod` it is the registry key. */
  readonly category: string;
  /** What the method is; `card` asks for the card's connectors, the others for the method's own. */
  readonly kind: MethodKind;
  /** Backend `payment_experience` the SDK will run (the registry row's), when the method has one. */
  readonly experience: string | undefined;
  /** Bank codes the payment lists for the method (E1 `bank_names`); empty when it lists none. */
  readonly banks: readonly string[];
  /** The method's config dimension values from the registry row; `undefined` for a method that has none (the card). */
  readonly dimensions: MethodDimensions | undefined;
  /** A saved card's funding: only that type is asked. */
  readonly cardType?: CardFunding | undefined;
  readonly cardNetworks: CardNetworksByType;
  /** First non-blank country (typed, then prefilled); the provider normalises it. SECURITY: sensitive. */
  readonly countryCandidate?: Sensitive<string> | undefined;
  readonly mandateType: "mandate" | "non_mandate";
  readonly currency?: string | undefined;
  /** True when the intent already carries a root email. */
  readonly intentHasEmail: boolean;
}

/** A provider-side finding worth a warning log; the id is a config key, never a value. */
export interface FieldConfigEvent {
  readonly event: "rule_unknown" | "kind_unknown" | "target_rejected";
  readonly id: string;
}

export interface FieldConfigResult {
  readonly specs: readonly FieldSpec[];
  /** Counts only; includes the provider's `optionsConflicts`. */
  readonly diagnostics: FormDiagnostics;
  /** Events of a fresh computation; empty when the answer came from the provider's memo. */
  readonly events: readonly FieldConfigEvent[];
  /** True when the answer came from the provider's memo (no new events or logs). */
  readonly isCached: boolean;
  /** True when the country changes the provider's answer; the builder then sets the schema's `dependsOnCountry`. */
  readonly isCountrySensitive?: boolean;
}

/** Source of required fields for a payment. Synchronous: the caller awaits whatever the provider needs first. */
export interface FieldConfigProvider {
  readonly id: string;
  fieldsFor(request: FieldConfigRequest): FieldConfigResult;
}
