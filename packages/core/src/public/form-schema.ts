// Public types of the headless billing form: the fields the merchant renders and the values it passes back.
// SECURITY: no type here holds a value of the customer or of the payment; schemas and errors carry ids, codes and labels only.
import type { PaymentMethodType } from "./saved-payment-method.js";

/**
 * Stable id of a form field, such as `billing.address.line1` or `email`. It is derived from the place in the confirm
 * body the field writes to, so it stays the same across releases and is the id to use in `fields` and `defaultValues`.
 * A change to an id is a breaking change and is announced in the release notes. The set of ids is open: render
 * unknown ids as text fields and do not hard-code the list.
 * @since 0.1.0
 */
export type FieldId = string;

/**
 * How to render a field. The union is open: handle an unknown kind like `text`.
 * @since 0.1.0
 */
export type FormFieldKind =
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

/**
 * A check the merchant may run on its own. Advisory: `validateForm` is authoritative.
 * `regex.pattern` uses the JavaScript-safe subset and may be ignored.
 * @since 0.1.0
 */
export type FormFieldRule =
  | { readonly rule: "required" }
  | { readonly rule: "max_length"; readonly value: number }
  | { readonly rule: "regex"; readonly pattern: string }
  | { readonly rule: "email" }
  | { readonly rule: "phone" }
  | { readonly rule: "name" }
  | { readonly rule: "date_of_birth" };

/**
 * One input the merchant renders. Holds no value of any kind.
 * @since 0.1.0
 */
export interface FormField {
  /** Stable id; the key in `FormValues`, `FormErrors` and `confirm({ fields })`. */
  readonly id: FieldId;
  /** The input to render. */
  readonly kind: FormFieldKind;
  /** True when the field must be filled. */
  readonly required: boolean;
  /** Localized with the session's locale. */
  readonly label: string;
  /** Localized hint text. */
  readonly placeholder?: string;
  /** Choices of a `country`, `state`, `phone_country_code`, `bank` or `select` field. */
  readonly options?: readonly { readonly value: string; readonly label?: string }[];
  /** HTML `autocomplete` token. */
  readonly autocomplete?: string;
  /** Longest accepted value. */
  readonly maxLength?: number;
  /** Rules `validateForm` applies to a typed value. */
  readonly rules: readonly FormFieldRule[];
  /** Ids that receive this field's value too (the email field fills its aliases). */
  readonly composes?: readonly FieldId[];
  /** Fields of one group are shown together. Open union: treat an unknown group as none. */
  readonly group?: "name" | "address" | "phone" | "shipping_address" | "shipping_phone";
}

/**
 * The fields to render for a payment method, from `session.fetchFormSchema()`.
 * @since 0.1.0
 */
export interface FormSchema {
  /** Schema format version. */
  readonly version: 1;
  /** The method the fields belong to. */
  readonly paymentMethodType: PaymentMethodType;
  /** True for `card`: card data is collected only by the card elements, never by these fields. */
  readonly requiresCardFields: boolean;
  /**
   * False when the field configuration was unavailable or still loading when the schema was built.
   * Show a retry and call `fetchFormSchema` again; `confirm()` may still refuse with `field_required`.
   */
  readonly complete: boolean;
  /** Call `fetchFormSchema` again when this field's value changes. */
  readonly dependsOnCountry?: FieldId;
  /** Visible fields, in display order. */
  readonly fields: readonly FormField[];
}

/**
 * Options of `session.fetchFormSchema()`.
 * @since 0.1.0
 */
export interface FetchFormSchemaOptions {
  /**
   * ISO 3166-1 alpha-2. Builds the schema as if `fields['billing.address.country']` had this value; ignored when the
   * schema has no visible country field. Also pass the country in `fields` of `validateForm` and `confirm`.
   */
  readonly billingCountry?: string;
  /** Builds the schema for paying with this saved card instead of a new card. */
  readonly savedPaymentMethodId?: string;
}

/**
 * Values the customer entered, by field id.
 * @since 0.1.0
 */
export type FormValues = Readonly<Record<FieldId, string>>;

/**
 * Why one field failed. `message` is localized and generic; it never repeats the value.
 * @since 0.1.0
 */
export interface FormFieldError {
  /** `field_required` for a blank required field, `field_invalid` for a value that fails a rule. */
  readonly code: "field_required" | "field_invalid";
  /** The failed rule, such as `regex` or `max_length`. */
  readonly rule?: string;
  /** Localized, generic text. */
  readonly message: string;
}

/**
 * Errors by field id. Empty when every field is valid.
 * @since 0.1.0
 */
export type FormErrors = Readonly<Record<FieldId, FormFieldError>>;
